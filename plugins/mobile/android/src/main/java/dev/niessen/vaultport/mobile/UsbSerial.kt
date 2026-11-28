// SPDX-License-Identifier: GPL-3.0-or-later
package dev.niessen.vaultport.mobile

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import android.hardware.usb.UsbRequest
import android.os.Build
import android.os.SystemClock
import android.util.Base64
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger

@InvokeArg
class UsbSerialOpenArgs {
    lateinit var path: String
    var baudRate: Int = 115200
    var dataBits: Int = 8
    var stopBits: Int = 1
    var parity: String = "none"
    var flowControl: String = "none"
    lateinit var onEvent: Channel
}

@InvokeArg
class UsbSerialHandleArgs {
    var handle: Int = 0
}

@InvokeArg
class UsbSerialWriteArgs {
    var handle: Int = 0
    lateinit var data: String
}

@InvokeArg
class UsbSerialBreakArgs {
    var handle: Int = 0
    var millis: Int = 250
}

@InvokeArg
class UsbSerialLinesArgs {
    var handle: Int = 0
    var dtr: Boolean? = null
    var rts: Boolean? = null
}

/**
 * USB serial ports for the Rust core.
 *
 * Commands arrive on the main thread and must return quickly, so every USB operation of a
 * port runs on that port's single I/O thread, and a reader thread per port pushes received
 * bytes to Rust through the [Channel] given at open. `Channel.send` returns only once Rust took
 * the data, which may wait while the session is behind: that is the back-pressure, and the
 * reason nothing is ever sent from the main thread.
 */
class UsbSerialManager(activity: Activity) {
    // The application context outlives a recreated activity, and so do open sessions.
    private val context: Context = activity.applicationContext
    private val usb = context.getSystemService(Context.USB_SERVICE) as UsbManager
    private val ports = ConcurrentHashMap<Int, OpenPort>()

    /** Paths that are open or being opened, so that a port is never opened twice. */
    private val busyPaths: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val nextHandle = AtomicInteger(1)
    private var detachReceiverRegistered = false

    private val detachReceiver = object : BroadcastReceiver() {
        override fun onReceive(receiverContext: Context, intent: Intent) {
            if (intent.action != UsbManager.ACTION_USB_DEVICE_DETACHED) return
            val device = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
                ?: return
            for (port in ports.values) {
                if (port.deviceName == device.deviceName) port.detached = true
            }
        }
    }

    // ----- commands (main thread) ---------------------------------------------------------------

    fun list(invoke: Invoke) {
        val result = JSArray()
        for (device in usb.deviceList.values.sortedBy { it.deviceName }) {
            val probe = UsbSerialDrivers.probe(device) ?: continue
            val serial = try {
                device.serialNumber
            } catch (_: SecurityException) {
                null // Android 10+ reveals it only after the user granted access
            }
            for (port in 0 until probe.portCount) {
                val entry = JSObject()
                entry.put("path", if (probe.portCount > 1) "${device.deviceName}#$port" else device.deviceName)
                entry.put("vendorId", device.vendorId)
                entry.put("productId", device.productId)
                entry.put("manufacturer", device.manufacturerName)
                entry.put("product", device.productName)
                entry.put("serialNumber", serial)
                entry.put("driver", probe.driver)
                entry.put("port", port)
                entry.put("portCount", probe.portCount)
                result.put(entry)
            }
        }
        val ret = JSObject()
        ret.put("ports", result)
        invoke.resolve(ret)
    }

    fun open(invoke: Invoke) {
        val args = invoke.parseArgs(UsbSerialOpenArgs::class.java)
        val settings = try {
            LineSettings(
                baudRate = args.baudRate,
                dataBits = args.dataBits,
                stopBits = args.stopBits,
                parity = Parity.valueOf(args.parity.uppercase()),
                flowControl = FlowControl.valueOf(args.flowControl.uppercase()),
            )
        } catch (_: IllegalArgumentException) {
            return invoke.reject("Invalid serial settings", "unsupported")
        }
        val hash = args.path.lastIndexOf('#')
        val deviceName = if (hash >= 0) args.path.substring(0, hash) else args.path
        val portIndex = if (hash >= 0) args.path.substring(hash + 1).toIntOrNull() ?: -1 else 0
        val device = usb.deviceList[deviceName]
            ?: return invoke.reject("The USB device ${args.path} is not attached", "notFound")
        val driver = UsbSerialDrivers.create(device, portIndex)
            ?: return invoke.reject("${args.path} is not a supported USB serial adapter", "unsupported")
        if (!busyPaths.add(args.path)) {
            return invoke.reject("${args.path} is already open in another session", "busy")
        }
        registerDetachReceiver()
        if (usb.hasPermission(device)) {
            openPort(invoke, args, device, driver, settings)
        } else {
            requestPermission(device) { granted ->
                if (granted) {
                    openPort(invoke, args, device, driver, settings)
                } else {
                    busyPaths.remove(args.path)
                    invoke.reject("Access to the USB device was denied", "permissionDenied")
                }
            }
        }
    }

    fun write(invoke: Invoke) {
        val args = invoke.parseArgs(UsbSerialWriteArgs::class.java)
        val data = try {
            Base64.decode(args.data, Base64.NO_WRAP)
        } catch (_: IllegalArgumentException) {
            return invoke.reject("Invalid data")
        }
        onPort(invoke, args.handle) { it.write(data) }
    }

    fun sendBreak(invoke: Invoke) {
        val args = invoke.parseArgs(UsbSerialBreakArgs::class.java)
        onPort(invoke, args.handle) { it.sendBreak(args.millis.coerceIn(1, 10_000).toLong()) }
    }

    fun setLines(invoke: Invoke) {
        val args = invoke.parseArgs(UsbSerialLinesArgs::class.java)
        onPort(invoke, args.handle) { it.setLines(args.dtr, args.rts) }
    }

    fun close(invoke: Invoke) {
        val args = invoke.parseArgs(UsbSerialHandleArgs::class.java)
        val port = ports.remove(args.handle) ?: return invoke.resolve()
        port.close {
            busyPaths.remove(port.path)
            invoke.resolve()
        }
    }

    // ----- helpers ------------------------------------------------------------------------------

    private fun registerDetachReceiver() {
        if (detachReceiverRegistered) return
        ContextCompat.registerReceiver(
            context,
            detachReceiver,
            IntentFilter(UsbManager.ACTION_USB_DEVICE_DETACHED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        detachReceiverRegistered = true
    }

    private fun requestPermission(device: UsbDevice, done: (Boolean) -> Unit) {
        val action = "${context.packageName}.USB_PERMISSION"
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(receiverContext: Context, intent: Intent) {
                if (intent.action != action) return
                val target = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
                if (target != null && target.deviceName != device.deviceName) return
                try {
                    context.unregisterReceiver(this)
                } catch (_: IllegalArgumentException) {
                }
                done(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false) || usb.hasPermission(device))
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
        // Mutable so that the system can add the device and the user's answer; explicit (own
        // package) as Android 14 requires for mutable pending intents.
        val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val intent = Intent(action).setPackage(context.packageName)
        usb.requestPermission(device, PendingIntent.getBroadcast(context, device.deviceId, intent, flags))
    }

    private fun openPort(
        invoke: Invoke,
        args: UsbSerialOpenArgs,
        device: UsbDevice,
        driver: UsbSerialDriver,
        settings: LineSettings,
    ) {
        val handle = nextHandle.getAndIncrement()
        val io = Executors.newSingleThreadExecutor { r -> Thread(r, "usb-serial-io-$handle") }
        io.execute {
            var connection: UsbDeviceConnection? = null
            try {
                connection = usb.openDevice(device)
                    ?: throw SerialException("Could not open the USB device", "notFound")
                driver.open(connection)
                driver.configure(settings)
                val port = OpenPort(handle, args.path, device.deviceName, driver, connection, args.onEvent, io)
                if (ports.putIfAbsent(handle, port) != null) throw SerialException("Handle in use")
                port.start()
                val ret = JSObject()
                ret.put("handle", handle)
                invoke.resolve(ret)
            } catch (e: Exception) {
                driver.closeQuietly(connection)
                io.shutdown()
                busyPaths.remove(args.path)
                val code = (e as? SerialException)?.code ?: "io"
                invoke.reject(e.message ?: "Opening the USB device failed", code)
            }
        }
    }

    private fun onPort(invoke: Invoke, handle: Int, action: (OpenPort) -> Unit) {
        val port = ports[handle] ?: return invoke.reject("The serial session is closed", "closed")
        try {
            port.io.execute {
                try {
                    action(port)
                    invoke.resolve()
                } catch (e: SerialException) {
                    invoke.reject(e.message, e.code)
                } catch (e: Exception) {
                    invoke.reject(e.message ?: "USB serial operation failed", "io")
                }
            }
        } catch (_: RejectedExecutionException) {
            invoke.reject("The serial session is closed", "closed")
        }
    }

    private fun attached(deviceName: String): Boolean = usb.deviceList.containsKey(deviceName)

    private fun UsbSerialDriver.closeQuietly(connection: UsbDeviceConnection?) {
        if (connection == null) return
        try {
            this.close()
        } catch (_: Exception) {
        }
        connection.close()
    }

    /** An open port: its I/O thread, reader thread and the channel to Rust. */
    private inner class OpenPort(
        val handle: Int,
        val path: String,
        val deviceName: String,
        private val driver: UsbSerialDriver,
        private val connection: UsbDeviceConnection,
        private val channel: Channel,
        val io: ExecutorService,
    ) {
        @Volatile var detached = false

        @Volatile private var closed = false
        private val reader = Thread({ readLoop() }, "usb-serial-read-$handle")

        fun start() = reader.start()

        /**
         * Keeps one asynchronous read request queued and waits for it with a timeout. Unlike a
         * bulk transfer with a timeout, a request that times out stays queued, so no received
         * data is lost between polls.
         */
        private fun readLoop() {
            val size = driver.readBufferSize()
            val buffer = ByteBuffer.allocateDirect(size)
            val bytes = ByteArray(size)
            val request = UsbRequest()
            var failures = 0
            try {
                if (!request.initialize(connection, driver.readEndpoint) || !request.queue(buffer)) {
                    return sendClosed("error", "Could not read from the USB device")
                }
                while (!closed) {
                    if (detached) return sendClosed("disconnected", null)
                    val done = try {
                        connection.requestWait(READ_TIMEOUT_MS)
                    } catch (_: TimeoutException) {
                        continue
                    }
                    if (closed) return
                    if (done == null) {
                        // An error rather than an idle line.
                        if (!attached(deviceName)) {
                            detached = true
                        } else if (++failures >= MAX_READ_FAILURES) {
                            return sendClosed("error", "Reading from the USB device failed")
                        } else {
                            Thread.sleep(READ_RETRY_MS)
                        }
                        continue
                    }
                    if (done !== request) continue
                    failures = 0
                    val n = buffer.position()
                    if (n > 0) {
                        buffer.flip()
                        buffer.get(bytes, 0, n)
                        val data = driver.unwrap(bytes, n)
                        if (data.isNotEmpty()) {
                            val event = JSObject()
                            event.put("type", "data")
                            event.put("data", Base64.encodeToString(data, Base64.NO_WRAP))
                            // Blocks while the Rust session's queue is full (back-pressure).
                            channel.send(event)
                        }
                    }
                    buffer.clear()
                    if (!request.queue(buffer)) {
                        if (!attached(deviceName)) {
                            detached = true
                        } else {
                            return sendClosed("error", "Reading from the USB device failed")
                        }
                    }
                }
            } catch (_: InterruptedException) {
            } catch (e: Exception) {
                if (!closed) sendClosed("error", e.message ?: "Reading from the USB device failed")
            } finally {
                try {
                    request.cancel()
                } catch (_: Exception) {
                }
                try {
                    request.close()
                } catch (_: Exception) {
                }
            }
        }

        private fun sendClosed(reason: String, message: String?) {
            if (closed) return
            val event = JSObject()
            event.put("type", "closed")
            event.put("reason", reason)
            event.put("message", message)
            try {
                channel.send(event)
            } catch (_: Exception) {
            }
        }

        fun write(data: ByteArray) {
            val deadline = SystemClock.elapsedRealtime() + WRITE_TIMEOUT_MS
            val chunk = (driver.writeEndpoint.maxPacketSize * 64).coerceIn(64, UsbSerialDriver.MAX_TRANSFER)
            var offset = 0
            while (offset < data.size) {
                if (detached) throw SerialException("The USB device was unplugged", "closed")
                val remaining = deadline - SystemClock.elapsedRealtime()
                if (remaining <= 0) throw SerialException("Writing to the serial port timed out", "timeout")
                val length = minOf(chunk, data.size - offset)
                val slice = if (offset == 0 && length == data.size) data else data.copyOfRange(offset, offset + length)
                val started = SystemClock.elapsedRealtime()
                val n = connection.bulkTransfer(driver.writeEndpoint, slice, length, remaining.toInt())
                if (n > 0) {
                    offset += n
                } else if (!attached(deviceName)) {
                    detached = true
                    throw SerialException("The USB device was unplugged", "closed")
                } else if (n < 0 && SystemClock.elapsedRealtime() - started < remaining - WRITE_SLACK_MS) {
                    // Failed well before its timeout: an error, not flow control holding us off.
                    throw SerialException("Writing to the USB device failed")
                }
                // Otherwise the transfer timed out; the deadline check above ends the loop.
            }
        }

        fun sendBreak(millis: Long) {
            driver.setBreak(true)
            try {
                Thread.sleep(millis)
            } finally {
                driver.setBreak(false)
            }
        }

        fun setLines(dtr: Boolean?, rts: Boolean?) {
            driver.setLines(dtr ?: driver.dtrLevel, rts ?: driver.rtsLevel)
        }

        /** Stops the reader, releases the device on the I/O thread, then calls [done]. */
        fun close(done: () -> Unit) {
            closed = true
            try {
                io.execute {
                    try {
                        reader.join(READ_TIMEOUT_MS * 4L)
                    } catch (_: InterruptedException) {
                    }
                    driver.closeQuietly(connection)
                    done()
                }
            } catch (_: RejectedExecutionException) {
                done()
            }
            io.shutdown()
        }
    }

    companion object {
        private const val READ_TIMEOUT_MS = 200L
        private const val READ_RETRY_MS = 20L
        private const val MAX_READ_FAILURES = 25
        private const val WRITE_TIMEOUT_MS = 10_000L
        private const val WRITE_SLACK_MS = 50L
    }
}
