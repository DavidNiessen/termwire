// SPDX-License-Identifier: GPL-3.0-or-later
package dev.niessen.vaultport.mobile

import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface

/*
 * Drivers for USB serial adapters over the Android USB host API.
 *
 * Written for this project from the chips' public protocol descriptions (USB CDC PSTN 1.2,
 * FTDI and Silicon Labs AN571 application notes, and the request layouts that the Linux
 * kernel's cdc-acm, ftdi_sio, cp210x, ch341 and pl2303 drivers document). Every method except
 * [UsbSerialDriver.unwrap] runs on the port's single I/O thread; the reader thread only uses
 * the endpoints and [UsbSerialDriver.unwrap].
 */

/** A failure with an error code that the Rust side maps (see `UsbSerialErrorKind`). */
class SerialException(message: String, val code: String = "io") : Exception(message)

enum class Parity { NONE, ODD, EVEN }

enum class FlowControl { NONE, SOFTWARE, HARDWARE }

data class LineSettings(
    val baudRate: Int,
    val dataBits: Int,
    val stopBits: Int,
    val parity: Parity,
    val flowControl: FlowControl,
) {
    val is8N1: Boolean get() = dataBits == 8 && stopBits == 1 && parity == Parity.NONE
}

/** What [UsbSerialDrivers.probe] found on a device. */
data class ProbeResult(val driver: String, val portCount: Int)

abstract class UsbSerialDriver(val device: UsbDevice, val port: Int) {
    lateinit var connection: UsbDeviceConnection
        private set
    lateinit var readEndpoint: UsbEndpoint
        protected set
    lateinit var writeEndpoint: UsbEndpoint
        protected set

    private val claimed = mutableListOf<UsbInterface>()

    /** Current modem line state; drivers set both lines when the port opens. */
    protected var dtr = true
    protected var rts = true
    val dtrLevel: Boolean get() = dtr
    val rtsLevel: Boolean get() = rts
    protected var settings: LineSettings? = null

    /** Claims the interfaces, finds the endpoints and initializes the chip. */
    fun open(connection: UsbDeviceConnection) {
        this.connection = connection
        openInterfaces()
    }

    protected abstract fun openInterfaces()

    /** Applies line settings. Throws [SerialException] with code `unsupported` if the chip cannot. */
    abstract fun configure(settings: LineSettings)

    /** Drives the DTR and RTS lines. */
    abstract fun setLines(dtr: Boolean, rts: Boolean)

    /** Starts or ends a break condition. */
    abstract fun setBreak(on: Boolean)

    /** Size of the read buffer handed to bulk transfers. */
    open fun readBufferSize(): Int = (readEndpoint.maxPacketSize * 16).coerceIn(64, MAX_TRANSFER)

    /** Turns a received transfer into payload bytes (some chips prefix every packet). */
    open fun unwrap(buffer: ByteArray, length: Int): ByteArray = buffer.copyOf(length)

    /** Puts the chip back into a quiet state; the interfaces are released afterwards. */
    protected open fun shutdown() {}

    fun close() {
        try {
            shutdown()
        } catch (_: Exception) {
        }
        for (intf in claimed) {
            try {
                connection.releaseInterface(intf)
            } catch (_: Exception) {
            }
        }
        claimed.clear()
    }

    protected fun claim(intf: UsbInterface) {
        if (!connection.claimInterface(intf, true)) {
            throw SerialException("Could not claim the USB interface; is another app using the adapter?", "busy")
        }
        claimed.add(intf)
        if (intf.alternateSetting != 0) connection.setInterface(intf)
    }

    /** Uses the bulk endpoints of [intf]. */
    protected fun useBulkEndpoints(intf: UsbInterface) {
        val (inEp, outEp) = bulkEndpoints(intf)
        readEndpoint = inEp ?: throw SerialException("The USB device has no bulk input endpoint", "unsupported")
        writeEndpoint = outEp ?: throw SerialException("The USB device has no bulk output endpoint", "unsupported")
    }

    protected fun controlOut(requestType: Int, request: Int, value: Int, index: Int, data: ByteArray? = null) {
        val length = data?.size ?: 0
        val n = connection.controlTransfer(requestType, request, value, index, data, length, CONTROL_TIMEOUT_MS)
        if (n < 0 || n < length) {
            throw SerialException("The adapter rejected a control request (0x${request.toString(16)})")
        }
    }

    /** Reads [length] bytes from a control request, or `null` if the device stalls or sends fewer. */
    protected fun controlIn(requestType: Int, request: Int, value: Int, index: Int, length: Int): ByteArray? {
        val buffer = ByteArray(length)
        val n = connection.controlTransfer(requestType, request, value, index, buffer, length, CONTROL_TIMEOUT_MS)
        return if (n == length) buffer else null
    }

    protected fun requireFlowControl(settings: LineSettings, supported: Set<FlowControl>, chip: String) {
        if (settings.flowControl !in supported) {
            val mode = if (settings.flowControl == FlowControl.HARDWARE) "hardware (RTS/CTS)" else "software (XON/XOFF)"
            throw SerialException("$chip adapters do not support $mode flow control", "unsupported")
        }
    }

    protected fun requireDataBits(settings: LineSettings, supported: IntRange, chip: String) {
        if (settings.dataBits !in supported) {
            throw SerialException("$chip adapters do not support ${settings.dataBits} data bits", "unsupported")
        }
    }

    companion object {
        const val CONTROL_TIMEOUT_MS = 1000

        /** Largest bulk transfer that every supported Android version accepts. */
        const val MAX_TRANSFER = 16384

        fun bulkEndpoints(intf: UsbInterface): Pair<UsbEndpoint?, UsbEndpoint?> {
            var inEp: UsbEndpoint? = null
            var outEp: UsbEndpoint? = null
            for (i in 0 until intf.endpointCount) {
                val ep = intf.getEndpoint(i)
                if (ep.type != UsbConstants.USB_ENDPOINT_XFER_BULK) continue
                if (ep.direction == UsbConstants.USB_DIR_IN) {
                    if (inEp == null) inEp = ep
                } else if (outEp == null) {
                    outEp = ep
                }
            }
            return inEp to outEp
        }

        fun hasBulkPair(intf: UsbInterface): Boolean =
            bulkEndpoints(intf).let { it.first != null && it.second != null }

        fun le32(value: Int): ByteArray = byteArrayOf(
            value.toByte(),
            (value ushr 8).toByte(),
            (value ushr 16).toByte(),
            (value ushr 24).toByte(),
        )

        /** `bcdDevice` from the device descriptor (chip revision), or 0 if unreadable. */
        fun bcdDevice(connection: UsbDeviceConnection): Int {
            val raw = connection.rawDescriptors ?: return 0
            if (raw.size < 14) return 0
            return ((raw[13].toInt() and 0xff) shl 8) or (raw[12].toInt() and 0xff)
        }
    }
}

// ----- CDC-ACM -------------------------------------------------------------------------------

/** USB CDC Abstract Control Model: native USB consoles, many microcontrollers, CH9102/CH343. */
class CdcAcmDriver(
    device: UsbDevice,
    port: Int,
    private val control: UsbInterface,
    private val data: UsbInterface,
) : UsbSerialDriver(device, port) {
    override fun openInterfaces() {
        claim(control)
        if (data !== control) claim(data)
        useBulkEndpoints(data)
        setLines(dtr = true, rts = true)
    }

    override fun configure(settings: LineSettings) {
        requireFlowControl(settings, setOf(FlowControl.NONE), "USB CDC-ACM")
        val coding = le32(settings.baudRate) + byteArrayOf(
            (if (settings.stopBits == 2) 2 else 0).toByte(),
            when (settings.parity) {
                Parity.NONE -> 0
                Parity.ODD -> 1
                Parity.EVEN -> 2
            }.toByte(),
            settings.dataBits.toByte(),
        )
        // Devices without a real UART (native USB consoles) may stall this; like Linux, carry on.
        try {
            controlOut(REQ_TYPE, SET_LINE_CODING, 0, control.id, coding)
        } catch (_: SerialException) {
        }
        this.settings = settings
    }

    override fun setLines(dtr: Boolean, rts: Boolean) {
        this.dtr = dtr
        this.rts = rts
        try {
            controlOut(REQ_TYPE, SET_CONTROL_LINE_STATE, (if (dtr) 1 else 0) or (if (rts) 2 else 0), control.id)
        } catch (_: SerialException) {
        }
    }

    override fun setBreak(on: Boolean) {
        try {
            controlOut(REQ_TYPE, SEND_BREAK, if (on) 0xffff else 0, control.id)
        } catch (_: SerialException) {
            throw SerialException("This USB CDC-ACM device does not support breaks", "unsupported")
        }
    }

    companion object {
        private const val REQ_TYPE = 0x21 // class request to the interface, host to device
        private const val SET_LINE_CODING = 0x20
        private const val SET_CONTROL_LINE_STATE = 0x22
        private const val SEND_BREAK = 0x23

        private const val SUBCLASS_ACM = 2

        /** Pairs of (communication interface, data interface), one per ACM function. */
        fun functions(device: UsbDevice): List<Pair<UsbInterface, UsbInterface>> {
            val interfaces = (0 until device.interfaceCount).map { device.getInterface(it) }
            val result = mutableListOf<Pair<UsbInterface, UsbInterface>>()
            for ((i, intf) in interfaces.withIndex()) {
                if (intf.interfaceClass != UsbConstants.USB_CLASS_COMM || intf.interfaceSubclass != SUBCLASS_ACM) continue
                if (intf.alternateSetting != 0) continue
                // The data interface follows the communication interface (union descriptor).
                val data = interfaces.drop(i + 1).firstOrNull { candidate ->
                    candidate.interfaceClass == UsbConstants.USB_CLASS_CDC_DATA && UsbSerialDriver.hasBulkPair(candidate)
                } ?: if (UsbSerialDriver.hasBulkPair(intf)) intf else null
                if (data != null && result.none { it.second.id == data.id }) result.add(intf to data)
            }
            return result
        }
    }
}

// ----- FTDI ----------------------------------------------------------------------------------

/** FTDI FT232R, FT2232C/D/H, FT4232H, FT232H and FT-X (FT230X, FT231X, FT234XD). */
class FtdiDriver(device: UsbDevice, port: Int) : UsbSerialDriver(device, port) {
    /** `wIndex` that addresses this port: 0 on single-port chips, interface A = 1, B = 2, ... */
    private val portIndex = if (interfaceIds(device).size > 1) port + 1 else 0
    private var hiSpeed = false
    private var baudIndexInHighByte = false
    private var lineValue = 8

    override fun openInterfaces() {
        val intf = interfaceIds(device).getOrNull(port)?.let { id ->
            (0 until device.interfaceCount).map { device.getInterface(it) }.first { it.id == id }
        } ?: throw SerialException("The FTDI adapter has no port ${port + 1}", "notFound")
        claim(intf)
        useBulkEndpoints(intf)
        when (bcdDevice(connection)) {
            0x0500 -> baudIndexInHighByte = true // FT2232C/D
            0x0700, 0x0800, 0x0900 -> { // FT2232H, FT4232H, FT232H
                hiSpeed = true
                baudIndexInHighByte = true
            }
            0x1000 -> baudIndexInHighByte = true // FT-X series
        }
        controlOut(REQ_OUT, SIO_RESET, 0, portIndex)
        setLines(dtr = true, rts = true)
    }

    override fun configure(settings: LineSettings) {
        requireDataBits(settings, 7..8, "FTDI")
        val divisor = divisor(settings.baudRate)
        var index = divisor ushr 16
        if (baudIndexInHighByte) index = (index shl 8) or portIndex
        controlOut(REQ_OUT, SIO_SET_BAUD_RATE, divisor and 0xffff, index)

        val parity = when (settings.parity) {
            Parity.NONE -> 0
            Parity.ODD -> 1
            Parity.EVEN -> 2
        }
        lineValue = settings.dataBits or (parity shl 8) or ((if (settings.stopBits == 2) 2 else 0) shl 11)
        controlOut(REQ_OUT, SIO_SET_DATA, lineValue, portIndex)

        val (flowValue, flowBits) = when (settings.flowControl) {
            FlowControl.NONE -> 0 to 0
            FlowControl.HARDWARE -> 0 to 0x0100
            FlowControl.SOFTWARE -> ((XOFF shl 8) or XON) to 0x0400
        }
        controlOut(REQ_OUT, SIO_SET_FLOW_CTRL, flowValue, flowBits or portIndex)
        this.settings = settings
    }

    private fun divisor(baud: Int): Int {
        val max = if (hiSpeed) 12_000_000 else 3_000_000
        if (baud > max) throw SerialException("This FTDI adapter supports at most $max baud", "unsupported")
        return if (hiSpeed && baud >= 1200) {
            encode(roundedDiv(8L * 120_000_000, 10L * baud)) or 0x20000
        } else {
            encode(roundedDiv(48_000_000L, 2L * baud))
        }
    }

    override fun setLines(dtr: Boolean, rts: Boolean) {
        this.dtr = dtr
        this.rts = rts
        controlOut(REQ_OUT, SIO_MODEM_CTRL, 0x0300 or (if (dtr) 1 else 0) or (if (rts) 2 else 0), portIndex)
    }

    override fun setBreak(on: Boolean) {
        controlOut(REQ_OUT, SIO_SET_DATA, if (on) lineValue or BREAK_BIT else lineValue, portIndex)
    }

    override fun readBufferSize(): Int {
        val packet = readEndpoint.maxPacketSize.coerceAtLeast(64)
        return (packet * 16).coerceAtMost(MAX_TRANSFER / packet * packet)
    }

    /** Every packet starts with two modem status bytes. */
    override fun unwrap(buffer: ByteArray, length: Int): ByteArray {
        val packet = readEndpoint.maxPacketSize.coerceAtLeast(64)
        val out = ByteArray(length)
        var size = 0
        var offset = 0
        while (offset < length) {
            val end = minOf(offset + packet, length)
            val start = offset + STATUS_BYTES
            if (end > start) {
                System.arraycopy(buffer, start, out, size, end - start)
                size += end - start
            }
            offset += packet
        }
        return out.copyOf(size)
    }

    companion object {
        private const val REQ_OUT = 0x40 // vendor request to the device, host to device
        private const val SIO_RESET = 0x00
        private const val SIO_MODEM_CTRL = 0x01
        private const val SIO_SET_FLOW_CTRL = 0x02
        private const val SIO_SET_BAUD_RATE = 0x03
        private const val SIO_SET_DATA = 0x04
        private const val BREAK_BIT = 0x4000
        private const val STATUS_BYTES = 2
        private const val XON = 0x11
        private const val XOFF = 0x13

        /** Fractional divisor codes for eighths of the integer divisor. */
        private val FRACTION = intArrayOf(0, 3, 2, 4, 1, 5, 6, 7)

        private fun roundedDiv(numerator: Long, denominator: Long): Int =
            ((numerator + denominator / 2) / denominator).toInt()

        /** Encodes a divisor given in eighths into the chip's 17-bit divisor format. */
        private fun encode(divisor3: Int): Int {
            var divisor = (divisor3 ushr 3) or (FRACTION[divisor3 and 7] shl 14)
            if (divisor == 1) {
                divisor = 0 // 1.0: the chip's fastest rate
            } else if (divisor == 0x4001) {
                divisor = 1 // 1.5
            }
            return divisor
        }

        fun interfaceIds(device: UsbDevice): List<Int> =
            (0 until device.interfaceCount).map { device.getInterface(it).id }.distinct().sorted()
    }
}

// ----- Silicon Labs CP210x -------------------------------------------------------------------

/** Silicon Labs CP2102/CP2102N, CP2104, CP2105 (two ports), CP2108 (four ports), CP2109. */
class Cp210xDriver(device: UsbDevice, port: Int) : UsbSerialDriver(device, port) {
    private var index = 0

    override fun openInterfaces() {
        val intf = FtdiDriver.interfaceIds(device).getOrNull(port)?.let { id ->
            (0 until device.interfaceCount).map { device.getInterface(it) }.first { it.id == id }
        } ?: throw SerialException("The CP210x adapter has no port ${port + 1}", "notFound")
        index = intf.id
        claim(intf)
        useBulkEndpoints(intf)
        controlOut(REQ_OUT, IFC_ENABLE, 1, index)
        setLines(dtr = true, rts = true)
    }

    override fun configure(settings: LineSettings) {
        requireDataBits(settings, 5..8, "CP210x")
        controlOut(REQ_OUT, SET_BAUDRATE, 0, index, le32(settings.baudRate))
        val parity = when (settings.parity) {
            Parity.NONE -> 0
            Parity.ODD -> 1
            Parity.EVEN -> 2
        }
        val stop = if (settings.stopBits == 2) 2 else 0
        try {
            controlOut(REQ_OUT, SET_LINE_CTL, (settings.dataBits shl 8) or (parity shl 4) or stop, index)
        } catch (_: SerialException) {
            throw SerialException("The CP210x adapter does not support these line settings", "unsupported")
        }
        this.settings = settings
        writeFlow()
    }

    /** Flow control and, with it, the DTR/RTS line state. */
    private fun writeFlow() {
        val flow = settings?.flowControl ?: FlowControl.NONE
        val hardware = flow == FlowControl.HARDWARE
        val handshake = (if (dtr) 0x01 else 0x00) or (if (hardware) CTS_HANDSHAKE else 0)
        val rtsBits = when {
            hardware && rts -> RTS_FLOW_CONTROL
            rts -> RTS_ACTIVE
            else -> 0
        }
        val replace = rtsBits or (if (flow == FlowControl.SOFTWARE) AUTO_TRANSMIT or AUTO_RECEIVE else 0)
        controlOut(REQ_OUT, SET_FLOW, 0, index, le32(handshake) + le32(replace) + le32(XON_LIMIT) + le32(XOFF_LIMIT))
    }

    override fun setLines(dtr: Boolean, rts: Boolean) {
        this.dtr = dtr
        this.rts = rts
        if (settings?.flowControl == FlowControl.HARDWARE) {
            // RTS is under flow control, so its state goes through the flow settings.
            writeFlow()
        } else {
            controlOut(REQ_OUT, SET_MHS, 0x0300 or (if (dtr) 1 else 0) or (if (rts) 2 else 0), index)
        }
    }

    override fun setBreak(on: Boolean) {
        controlOut(REQ_OUT, SET_BREAK, if (on) 1 else 0, index)
    }

    override fun shutdown() {
        controlOut(REQ_OUT, IFC_ENABLE, 0, index)
    }

    companion object {
        private const val REQ_OUT = 0x41 // vendor request to the interface, host to device
        private const val IFC_ENABLE = 0x00
        private const val SET_LINE_CTL = 0x03
        private const val SET_BREAK = 0x05
        private const val SET_MHS = 0x07
        private const val SET_FLOW = 0x13
        private const val SET_BAUDRATE = 0x1e

        private const val CTS_HANDSHAKE = 0x08
        private const val AUTO_TRANSMIT = 0x01
        private const val AUTO_RECEIVE = 0x02
        private const val RTS_ACTIVE = 0x40
        private const val RTS_FLOW_CONTROL = 0x80
        private const val XON_LIMIT = 128
        private const val XOFF_LIMIT = 128
    }
}

// ----- WCH CH340 / CH341 ---------------------------------------------------------------------

/** WCH CH340 and CH341 in serial mode. */
class Ch34xDriver(device: UsbDevice, port: Int) : UsbSerialDriver(device, port) {
    private var version = 0
    private var limitedPrescaler = false
    private var breakSupported = true

    override fun openInterfaces() {
        val intf = device.getInterface(0)
        claim(intf)
        useBulkEndpoints(intf)
        version = controlIn(REQ_IN, READ_VERSION, 0, 0, 2)?.let { it[0].toInt() and 0xff }
            ?: throw SerialException("The CH34x adapter did not report its version")
        controlOut(REQ_OUT, SERIAL_INIT, 0, 0)
        // Chips that cannot read the break register also need the lower base clock.
        if (controlIn(REQ_IN, READ_REG, REG_BREAK, 0, 2) == null) {
            limitedPrescaler = true
            breakSupported = false
        }
        setLines(dtr = true, rts = true)
    }

    override fun configure(settings: LineSettings) {
        requireFlowControl(settings, setOf(FlowControl.NONE), "CH34x")
        requireDataBits(settings, 5..8, "CH34x")
        if (version < 0x30 && !settings.is8N1) {
            throw SerialException("This CH34x revision supports 8N1 only", "unsupported")
        }
        var value = divisor(settings.baudRate)
        // Without bit 7, newer chips buffer input until a full packet has arrived.
        if (version > 0x27) value = value or 0x80
        controlOut(REQ_OUT, WRITE_REG, (REG_DIVISOR shl 8) or REG_PRESCALER, value)
        if (version >= 0x30) {
            var lcr = LCR_ENABLE_RX or LCR_ENABLE_TX or (settings.dataBits - 5)
            if (settings.parity != Parity.NONE) {
                lcr = lcr or LCR_ENABLE_PARITY
                if (settings.parity == Parity.EVEN) lcr = lcr or LCR_PARITY_EVEN
            }
            if (settings.stopBits == 2) lcr = lcr or LCR_STOP_BITS_2
            controlOut(REQ_OUT, WRITE_REG, (REG_LCR2 shl 8) or REG_LCR, lcr)
        }
        this.settings = settings
    }

    /**
     * Prescaler and divisor register value: rate = 48 MHz / (2^(12 - 3 * ps - fact) * div)
     * with 0 <= ps <= 3, fact in {0, 1} and 2 <= div <= 256 (9 <= div when fact = 1).
     */
    private fun divisor(baud: Int): Int {
        if (baud > MAX_RATE) throw SerialException("CH34x adapters support at most $MAX_RATE baud", "unsupported")
        val speed = baud.coerceAtLeast(MIN_RATE).toLong()
        var ps = 3
        while (ps >= 0 && speed <= minRate(ps)) ps--
        if (ps < 0) throw SerialException("Unsupported baud rate $baud", "unsupported")
        var fact = 1
        var clockDiv = clockDiv(ps, fact).toLong()
        var div = CLOCK / (clockDiv * speed)
        if (div < 9 || div > 255 || (ps < 3 && limitedPrescaler)) {
            div /= 2
            clockDiv *= 2
            fact = 0
        }
        if (div < 2) throw SerialException("Unsupported baud rate $baud", "unsupported")
        // Take the next divisor when it lands closer to the requested rate.
        if (16 * CLOCK / (clockDiv * div) - 16 * speed >= 16 * speed - 16 * CLOCK / (clockDiv * (div + 1))) div++
        // Prefer the lower base clock for even divisors: the receiver then tolerates more error.
        if (fact == 1 && div % 2 == 0L) {
            div /= 2
            fact = 0
        }
        return ((0x100 - div.toInt()) shl 8) or (fact shl 2) or ps
    }

    override fun setLines(dtr: Boolean, rts: Boolean) {
        this.dtr = dtr
        this.rts = rts
        val control = (if (dtr) BIT_DTR else 0) or (if (rts) BIT_RTS else 0)
        controlOut(REQ_OUT, MODEM_CTRL, control.inv() and 0xffff, 0)
    }

    override fun setBreak(on: Boolean) {
        if (!breakSupported) throw SerialException("This CH34x adapter cannot send breaks", "unsupported")
        val reg = controlIn(REQ_IN, READ_REG, BREAK_REGS, 0, 2)
            ?: throw SerialException("Reading the CH34x break register failed")
        var low = reg[0].toInt() and 0xff
        var high = reg[1].toInt() and 0xff
        if (on) {
            low = low and NBREAK_BITS.inv()
            high = high and LCR_ENABLE_TX.inv()
        } else {
            low = low or NBREAK_BITS
            high = high or LCR_ENABLE_TX
        }
        controlOut(REQ_OUT, WRITE_REG, BREAK_REGS, ((high and 0xff) shl 8) or (low and 0xff))
    }

    companion object {
        private const val REQ_OUT = 0x40 // vendor request to the device, host to device
        private const val REQ_IN = 0xc0 // vendor request to the device, device to host
        private const val READ_VERSION = 0x5f
        private const val WRITE_REG = 0x9a
        private const val READ_REG = 0x95
        private const val SERIAL_INIT = 0xa1
        private const val MODEM_CTRL = 0xa4

        private const val REG_BREAK = 0x05
        private const val REG_PRESCALER = 0x12
        private const val REG_DIVISOR = 0x13
        private const val REG_LCR = 0x18
        private const val REG_LCR2 = 0x25
        private const val BREAK_REGS = (REG_LCR shl 8) or REG_BREAK

        private const val NBREAK_BITS = 0x01
        private const val LCR_ENABLE_RX = 0x80
        private const val LCR_ENABLE_TX = 0x40
        private const val LCR_PARITY_EVEN = 0x10
        private const val LCR_ENABLE_PARITY = 0x08
        private const val LCR_STOP_BITS_2 = 0x04

        private const val BIT_RTS = 1 shl 6
        private const val BIT_DTR = 1 shl 5

        private const val CLOCK = 48_000_000L
        private fun clockDiv(ps: Int, fact: Int) = 1 shl (12 - 3 * ps - fact)
        private fun minRate(ps: Int) = CLOCK / (clockDiv(ps, 1) * 512)
        private const val MIN_RATE = 46
        private const val MAX_RATE = 3_000_000
    }
}

// ----- Prolific PL2303 -----------------------------------------------------------------------

/** Prolific PL2303 (legacy H, HX/HXD/TA/TB) and the PL2303G series ("HXN"). */
class Pl2303Driver(device: UsbDevice, port: Int) : UsbSerialDriver(device, port) {
    private enum class Type { LEGACY, HX, HXN }

    private var type = Type.HX

    override fun openInterfaces() {
        val interfaces = (0 until device.interfaceCount).map { device.getInterface(it) }
        val intf = interfaces.firstOrNull { it.alternateSetting == 0 }
            ?: throw SerialException("The PL2303 adapter has no interface", "unsupported")
        claim(intf)
        // Some early adapters put the bulk endpoints on a second interface.
        val bulk = interfaces.firstOrNull { hasBulkPair(it) }
            ?: throw SerialException("The PL2303 adapter has no bulk endpoints", "unsupported")
        if (bulk.id != intf.id) claim(bulk)
        useBulkEndpoints(bulk)

        val raw = connection.rawDescriptors
        val deviceClass = raw?.getOrNull(4)?.toInt()?.and(0xff) ?: 0
        val maxPacket0 = raw?.getOrNull(7)?.toInt()?.and(0xff) ?: 64
        type = when {
            deviceClass == 0x02 || maxPacket0 != 64 -> Type.LEGACY
            // The G series no longer answers the old status request.
            controlIn(VENDOR_IN, VENDOR_READ, 0x8080, 0, 1) == null -> Type.HXN
            else -> Type.HX
        }
        if (type == Type.HXN) {
            vendorWrite(HXN_RESET_REG, HXN_RESET_PIPES)
        } else {
            // Initialization sequence the vendor driver sends.
            vendorRead(0x8484)
            vendorWrite(0x0404, 0)
            vendorRead(0x8484)
            vendorRead(0x8383)
            vendorRead(0x8484)
            vendorWrite(0x0404, 1)
            vendorRead(0x8484)
            vendorRead(0x8383)
            vendorWrite(0, 1)
            vendorWrite(1, 0)
            vendorWrite(2, if (type == Type.LEGACY) 0x24 else 0x44)
            if (type == Type.HX) {
                // Reset the upstream and downstream pipes.
                vendorWrite(8, 0)
                vendorWrite(9, 0)
            }
        }
        setLines(dtr = true, rts = true)
    }

    private fun vendorRead(value: Int): Int? {
        val request = if (type == Type.HXN) HXN_VENDOR_READ else VENDOR_READ
        return controlIn(VENDOR_IN, request, value, 0, 1)?.let { it[0].toInt() and 0xff }
    }

    private fun vendorWrite(value: Int, index: Int) {
        val request = if (type == Type.HXN) HXN_VENDOR_WRITE else VENDOR_WRITE
        controlOut(VENDOR_OUT, request, value, index)
    }

    private fun updateRegister(register: Int, mask: Int, value: Int) {
        val current = vendorRead(if (type == Type.HXN) register else register or 0x80)
            ?: throw SerialException("Reading a PL2303 register failed")
        vendorWrite(register, (current and mask.inv()) or (value and mask))
    }

    override fun configure(settings: LineSettings) {
        requireDataBits(settings, 5..8, "PL2303")
        if (type == Type.LEGACY) {
            requireFlowControl(settings, setOf(FlowControl.NONE, FlowControl.HARDWARE), "Older PL2303")
        }
        val coding = le32(baudRate(settings.baudRate)) + byteArrayOf(
            (if (settings.stopBits == 2) 2 else 0).toByte(),
            when (settings.parity) {
                Parity.NONE -> 0
                Parity.ODD -> 1
                Parity.EVEN -> 2
            }.toByte(),
            settings.dataBits.toByte(),
        )
        controlOut(CLASS_OUT, SET_LINE_REQUEST, 0, 0, coding)

        if (type == Type.HXN) {
            val value = when (settings.flowControl) {
                FlowControl.NONE -> HXN_FLOW_NONE
                FlowControl.HARDWARE -> HXN_FLOW_RTS_CTS
                FlowControl.SOFTWARE -> HXN_FLOW_XON_XOFF
            }
            updateRegister(HXN_FLOW_REG, HXN_FLOW_MASK, value)
        } else {
            val value = when (settings.flowControl) {
                FlowControl.NONE -> 0
                FlowControl.HARDWARE -> if (type == Type.LEGACY) 0x40 else 0x60
                FlowControl.SOFTWARE -> 0xc0
            }
            updateRegister(0, FLOW_MASK, value)
        }
        this.settings = settings
    }

    /** Older chips take only a fixed set of rates directly; pick the closest one. */
    private fun baudRate(baud: Int): Int {
        if (type == Type.HXN) return baud
        val max = if (type == Type.LEGACY) 1_228_800 else 6_000_000
        val rates = STANDARD_RATES.filter { it <= max }
        return rates.minByOrNull { kotlin.math.abs(it.toLong() - baud) } ?: baud
    }

    override fun setLines(dtr: Boolean, rts: Boolean) {
        this.dtr = dtr
        this.rts = rts
        controlOut(CLASS_OUT, SET_CONTROL_REQUEST, (if (dtr) 1 else 0) or (if (rts) 2 else 0), 0)
    }

    override fun setBreak(on: Boolean) {
        controlOut(CLASS_OUT, BREAK_REQUEST, if (on) 0xffff else 0, 0)
    }

    companion object {
        private const val VENDOR_OUT = 0x40
        private const val VENDOR_IN = 0xc0
        private const val CLASS_OUT = 0x21
        private const val VENDOR_READ = 0x01
        private const val VENDOR_WRITE = 0x01
        private const val HXN_VENDOR_READ = 0x81
        private const val HXN_VENDOR_WRITE = 0x80
        private const val SET_LINE_REQUEST = 0x20
        private const val SET_CONTROL_REQUEST = 0x22
        private const val BREAK_REQUEST = 0x23

        private const val FLOW_MASK = 0xf0
        private const val HXN_RESET_REG = 0x07
        private const val HXN_RESET_PIPES = 0x03
        private const val HXN_FLOW_REG = 0x0a
        private const val HXN_FLOW_MASK = 0x1c
        private const val HXN_FLOW_NONE = 0x1c
        private const val HXN_FLOW_RTS_CTS = 0x18
        private const val HXN_FLOW_XON_XOFF = 0x0c

        private val STANDARD_RATES = intArrayOf(
            75, 150, 300, 600, 1200, 1800, 2400, 3600, 4800, 7200, 9600, 14400, 19200, 28800,
            38400, 57600, 115200, 230400, 460800, 614400, 921600, 1228800, 2457600, 3000000, 6000000,
        )
    }
}

// ----- matching ------------------------------------------------------------------------------

object UsbSerialDrivers {
    private const val VID_FTDI = 0x0403
    private const val VID_SILABS = 0x10c4
    private const val VID_WCH = 0x1a86
    private const val VID_PROLIFIC = 0x067b
    private const val VID_ATEN = 0x0557

    private val FTDI = setOf(0x6001, 0x6006, 0x6010, 0x6011, 0x6014, 0x6015)
    private val CP210X = setOf(0xea60, 0xea61, 0xea63, 0xea70, 0xea71, 0xea7a, 0xea7b)
    private val CH34X = setOf(0x7523, 0x7522, 0x5523, 0xe523)
    private val PL2303 = setOf(0x2303, 0x23a3, 0x23b3, 0x23c3, 0x23d3, 0x23e3, 0x23f3)

    private fun vendorDriver(device: UsbDevice): String? = when {
        device.vendorId == VID_FTDI && device.productId in FTDI -> "ftdi"
        device.vendorId == VID_SILABS && device.productId in CP210X -> "cp210x"
        device.vendorId == VID_WCH && device.productId in CH34X -> "ch34x"
        device.vendorId == VID_PROLIFIC && device.productId in PL2303 -> "pl2303"
        device.vendorId == VID_ATEN && device.productId == 0x2008 -> "pl2303"
        else -> null
    }

    /** Which driver handles [device] and how many ports it has, without opening it. */
    fun probe(device: UsbDevice): ProbeResult? {
        when (val driver = vendorDriver(device)) {
            "ftdi", "cp210x" -> return ProbeResult(driver, FtdiDriver.interfaceIds(device).size.coerceAtLeast(1))
            null -> {}
            else -> return ProbeResult(driver, 1)
        }
        val acm = CdcAcmDriver.functions(device)
        return if (acm.isEmpty()) null else ProbeResult("cdc-acm", acm.size)
    }

    /** A driver for port [port] of [device], or `null` if the device is not supported. */
    fun create(device: UsbDevice, port: Int): UsbSerialDriver? {
        val probe = probe(device) ?: return null
        if (port !in 0 until probe.portCount) return null
        return when (probe.driver) {
            "ftdi" -> FtdiDriver(device, port)
            "cp210x" -> Cp210xDriver(device, port)
            "ch34x" -> Ch34xDriver(device, port)
            "pl2303" -> Pl2303Driver(device, port)
            else -> {
                val (control, data) = CdcAcmDriver.functions(device)[port]
                CdcAcmDriver(device, port, control, data)
            }
        }
    }
}
