# Changelog

## [0.1.1](https://github.com/DavidNiessen/termwire/compare/v0.1.0...v0.1.1) (2026-11-27)


### Bug Fixes

* **mobile:** compile the Android plugin against API 36 ([83a14f7](https://github.com/DavidNiessen/termwire/commit/83a14f75403a6e25ec188248b040d08646c9802b))


### Documentation

* update the README design with Readme Studio [skip ci] ([a8b4262](https://github.com/DavidNiessen/termwire/commit/a8b4262ddb6fc85e25d647240c7942e5c380b6d4))

## 0.1.0 (2026-11-27)


### Features

* **agent:** let AI agents manage servers over MCP ([41263c5](https://github.com/DavidNiessen/termwire/commit/41263c54c7d842bea64d1c255c7c1d9ea5e12c54))
* **agents:** add AI agent settings, approvals and activity log ([a13b687](https://github.com/DavidNiessen/termwire/commit/a13b687f43d8eeb4d00e3288e4f48a580ba0db28))
* **app:** add import, cloud, sync, log and file commands ([90f33e3](https://github.com/DavidNiessen/termwire/commit/90f33e3438eb4b708b7397c3622ac90ffed75552))
* **app:** connect SSH, Mosh, SFTP, forwarding, keys, serial and local AI ([57049e1](https://github.com/DavidNiessen/termwire/commit/57049e1c5f7e14dd6cc5c6a5730ede4b4fbde909))
* **app:** scaffold Tauri core with vault, entity and session commands ([e2e2fa9](https://github.com/DavidNiessen/termwire/commit/e2e2fa92201cc5306277b5b7f18d80df90bdb187))
* **cloud-inventory:** add AWS, DigitalOcean and Azure inventory clients ([c7a2cfd](https://github.com/DavidNiessen/termwire/commit/c7a2cfdea193c6a6949966aba8d743b18aa4df48))
* **cloud-inventory:** add crate with SigV4 signer and HTTP helpers ([03f0f2f](https://github.com/DavidNiessen/termwire/commit/03f0f2ffe6d455d14f0d5cb5942df30ae024c360))
* **core-model:** add domain model with per-parameter inheritance ([373572c](https://github.com/DavidNiessen/termwire/commit/373572c1944a719b7003fea857f6c3e594bba649))
* **desktop:** add a session logging toggle ([fd79c0b](https://github.com/DavidNiessen/termwire/commit/fd79c0b481cbcd7a2fc2ef6aee84fc6e2333867d))
* **desktop:** add typed backend readers for vault settings ([3c38934](https://github.com/DavidNiessen/termwire/commit/3c389342c0ba50a1e7061a6e7818792e2bc0cc77))
* **desktop:** lock the vault when the computer sleeps ([80b6f8a](https://github.com/DavidNiessen/termwire/commit/80b6f8a9c56a753ab86826bf9e536bba814643c4))
* **hw-keys:** add platform-bound biometric key backends ([ff3420c](https://github.com/DavidNiessen/termwire/commit/ff3420c12f789f23aecd618f86729be4db0dd2e9))
* **hw-keys:** encode OpenSSH security key and ECDSA signature formats ([5ab03f4](https://github.com/DavidNiessen/termwire/commit/5ab03f46a68fc541a992895f9b61c3707ed6e1c7))
* **hw-keys:** enroll and sign with FIDO2 security keys over USB HID ([2ff03b9](https://github.com/DavidNiessen/termwire/commit/2ff03b9aa9817bf7eee61ddf349c1ea9dfb2057c))
* **hw-keys:** map hardware keys to core-model key metadata ([c2c86bf](https://github.com/DavidNiessen/termwire/commit/c2c86bf59819f555a58d02abc3f553d068b5c5f8))
* **importers:** add format detection and import entry points ([a31bcef](https://github.com/DavidNiessen/termwire/commit/a31bcefca2d4fe77e32d9f65dce24167394f752d))
* **importers:** add import bundle, validation and shared helpers ([bc31932](https://github.com/DavidNiessen/termwire/commit/bc319324ce357546a4a58aec6734dd698ca247fb))
* **importers:** import hosts from CSV ([6627377](https://github.com/DavidNiessen/termwire/commit/66273776bae30434b5f313d490fc95a7698cec25))
* **importers:** import MobaXterm bookmarks ([f277587](https://github.com/DavidNiessen/termwire/commit/f277587938f9625f2479fe97da0743992a6868df))
* **importers:** import PuTTY registry exports ([664aec7](https://github.com/DavidNiessen/termwire/commit/664aec7a46a06a578c8db823ba1bee917804b590))
* **importers:** import SecureCRT XML exports ([7888dbc](https://github.com/DavidNiessen/termwire/commit/7888dbca333a726c2397f618458f821f64dd3b14))
* **importers:** parse OpenSSH known_hosts ([274843b](https://github.com/DavidNiessen/termwire/commit/274843b6ddc77b8d7482d5e11b37588e61e3b1ec))
* **importers:** parse OpenSSH ssh_config ([971b423](https://github.com/DavidNiessen/termwire/commit/971b42303d50752f800fccc39010b7783e6c8abe))
* **local-ai:** add llama.cpp inference engine behind the llama feature ([304a153](https://github.com/DavidNiessen/termwire/commit/304a153e33a64ec7e1e4d3f652b087336f9d8950))
* **local-ai:** add model manager with install, load and status ([6a63ad5](https://github.com/DavidNiessen/termwire/commit/6a63ad5e57882b60cbd87e77499dd63acdcb6d32))
* **local-ai:** add pinned model catalog and verifying downloader ([4cab673](https://github.com/DavidNiessen/termwire/commit/4cab6737fa58acd966b4300e5f1d52aa0fbe2a83))
* **local-ai:** add prompt construction, output grammars and validation ([a0b9a67](https://github.com/DavidNiessen/termwire/commit/a0b9a67a01650c5211e8dd36930178b6afb03770))
* **mcp-server:** add a minimal Model Context Protocol tool server ([e6284ff](https://github.com/DavidNiessen/termwire/commit/e6284ffd1a07faba8ecd3afc115468a791cd22ff))
* **mobile:** add native secure storage, keep-alive and hardware keys ([0909197](https://github.com/DavidNiessen/termwire/commit/0909197833f7b85078c47b61197c60272ff13b93))
* **mosh:** add protobuf messages and instruction fragmentation ([e8aff28](https://github.com/DavidNiessen/termwire/commit/e8aff289b61a06f1c9d971beb2975c311a376eea))
* **mosh:** add sans-IO SSP transport state machine ([75d7210](https://github.com/DavidNiessen/termwire/commit/75d7210cd61d1b376053afa7cea2017e6f7c2871))
* **mosh:** add session key and AES-128-OCB3 datagram sealing ([daddae9](https://github.com/DavidNiessen/termwire/commit/daddae95ce6bc7e30279013b9a02e022359a13bb))
* **mosh:** add tokio UDP session with roaming and bootstrap parser ([0de3438](https://github.com/DavidNiessen/termwire/commit/0de3438b58d35f139008ba7a2cb3905ae585310e))
* **serial-io:** add async serial console sessions ([0f10a72](https://github.com/DavidNiessen/termwire/commit/0f10a729c6161571597555666060cd62d258634e))
* **session-log:** record encrypted, chunked asciicast session logs ([663df00](https://github.com/DavidNiessen/termwire/commit/663df00768f4aed0608457a57ca5206fde9c4252))
* **settings:** make every visible settings toggle take effect ([8dbca74](https://github.com/DavidNiessen/termwire/commit/8dbca743af520cf4fbb8b84bfd026d96964ccfe0))
* **sftp:** add edit-and-upload sessions ([499a5c3](https://github.com/DavidNiessen/termwire/commit/499a5c366678de35a0c9f7243fc26eb3a8162ddd))
* **sftp:** add FileSystem trait with local and SFTP backends ([1a5bc53](https://github.com/DavidNiessen/termwire/commit/1a5bc53bcbccb2f619958b96cc8f16882ce41f39))
* **sftp:** add resumable transfer queue ([10aa25c](https://github.com/DavidNiessen/termwire/commit/10aa25c12c494763c4fd12bf97d1d3f0974887da))
* **ssh:** add authorized_keys export to a connected host ([c46aebf](https://github.com/DavidNiessen/termwire/commit/c46aebf858f33be8ee124e088684f93a02ba1e58))
* **ssh:** add connections with jump hosts, auth, shells and exec ([8b7a590](https://github.com/DavidNiessen/termwire/commit/8b7a5907d8b9f6224d9ee09e76b72fb38efcce8d))
* **ssh:** add HTTP CONNECT and SOCKS5 proxy clients ([6e57e82](https://github.com/DavidNiessen/termwire/commit/6e57e825488bd1c89a207b17ca75c976dbb270b6))
* **ssh:** add key generation, import and certificate parsing ([3ddf6ed](https://github.com/DavidNiessen/termwire/commit/3ddf6edf071b9a523c1f8a7e4cea9cc5b2935e0c))
* **ssh:** add local, remote and dynamic port forwarding ([5fc945e](https://github.com/DavidNiessen/termwire/commit/5fc945ea7a5d48b02cfa4a72b3b0dfea29a02ea0))
* **ssh:** add ssh-engine crate with fingerprints and algorithm policy ([3e4095b](https://github.com/DavidNiessen/termwire/commit/3e4095b21f4b42c4de21123285a5d0cb27375a14))
* **ssh:** add strict known-hosts verification ([7a1a1a4](https://github.com/DavidNiessen/termwire/commit/7a1a1a46fb0d6be088b0ab90b0e025e73fe7c8f7))
* **ssh:** shell integration, OS detection and history import over SSH ([e57c142](https://github.com/DavidNiessen/termwire/commit/e57c142114d23d02d48697e31be529a718c86307))
* **sync:** add encrypted segment sync engine with folder backend ([7e62b4c](https://github.com/DavidNiessen/termwire/commit/7e62b4c07b4bd7177a1e0736d2c7ca1d4ffb8dd7))
* **sync:** add encrypted vault file export and device pairing ([e5f84f8](https://github.com/DavidNiessen/termwire/commit/e5f84f8f8b2656bf18bad90fd6502b9546a6c141))
* **sync:** add Git backend on gix with pluggable transport ([1cf1fc1](https://github.com/DavidNiessen/termwire/commit/1cf1fc122aada9917df62050dd4c1d7774d0e785))
* **sync:** add WebDAV and S3-compatible backends ([29ae0e6](https://github.com/DavidNiessen/termwire/commit/29ae0e611f542554fd2103d2590c93b88579f18c))
* **telnet:** add RFC 1143 option negotiation ([91b3084](https://github.com/DavidNiessen/termwire/commit/91b3084745f9bdbbccf617fce50be2385e23fbf5))
* **telnet:** add sans-IO codec with option support ([fef828f](https://github.com/DavidNiessen/termwire/commit/fef828f4075d25c017813f0102b22803ad44ac67))
* **telnet:** add tokio session with connect timeout ([375ee52](https://github.com/DavidNiessen/termwire/commit/375ee5256ef4fde25999096131c21d201951704a))
* **term-intel:** add built-in command specs and autocomplete engine ([933078f](https://github.com/DavidNiessen/termwire/commit/933078fe5aaf338e395315859a8457567c491cf0))
* **term-intel:** add opt-in bash, zsh and fish shell integration scripts ([735c4ce](https://github.com/DavidNiessen/termwire/commit/735c4ce1d602d34d68f06478fdb40aac95fb07c2))
* **term-intel:** add quote-aware shell tokenizer ([ed743f1](https://github.com/DavidNiessen/termwire/commit/ed743f1878fa65a7247c12421a41b8a7c0d8d8dc))
* **term-intel:** import bash, zsh and fish history into a frecency index ([f62309f](https://github.com/DavidNiessen/termwire/commit/f62309f1da5cd07fb47722c015ddd15e506e81a6))
* **term-intel:** parse shell integration sequences and password prompts ([7251abf](https://github.com/DavidNiessen/termwire/commit/7251abf6036091934159b21f0f45c3aa2f22c68b))
* **term-intel:** rate command risk deterministically ([0fce201](https://github.com/DavidNiessen/termwire/commit/0fce20124c220323a7bf2eec8c2302f7ab01c764))
* **terminal:** configurable local shell ([bb7c117](https://github.com/DavidNiessen/termwire/commit/bb7c1177d241e9886a582da9b2afd045bfae0551))
* **terminal:** inject shell integration into local shells ([5b6b850](https://github.com/DavidNiessen/termwire/commit/5b6b850eec93bc1cfca8eff7ce2fc92d9ba94ffc))
* **ui:** add design system, i18n and typed IPC layer ([71318ee](https://github.com/DavidNiessen/termwire/commit/71318ee93b1b98f7d4621b2ba47a12d86bcccc4d))
* **ui:** add OS-native title bar and responsive app shell ([321f7a6](https://github.com/DavidNiessen/termwire/commit/321f7a640b73db4c595ff7cb03fa8472a69bbf13))
* **ui:** add terminal, workspaces and dual-pane SFTP views ([4e57d8b](https://github.com/DavidNiessen/termwire/commit/4e57d8b6e1a44ea633e7f21c7f0a6c5de66c84b1))
* **ui:** add vault screens for hosts, keychain, snippets and settings ([b086f49](https://github.com/DavidNiessen/termwire/commit/b086f4928abe1740d2b811dc1bddcedce3c767db))
* **vault:** add encrypted CRDT vault on SQLite ([ff89b03](https://github.com/DavidNiessen/termwire/commit/ff89b033c5821b09c8c4de1cae28c6a96885b223))
* **vault:** derive purpose-bound subkeys with HKDF ([1dc62cc](https://github.com/DavidNiessen/termwire/commit/1dc62cc00c4267d59896b92bf96aa4388eb356dc))
* Termwire, a serverless cross-platform SSH/SFTP client ([977807f](https://github.com/DavidNiessen/termwire/commit/977807f9877ac09288ecafb726d8268734099141))


### Bug Fixes

* **agents:** accept nullable timestamps from the generated bindings ([5cca6c3](https://github.com/DavidNiessen/termwire/commit/5cca6c394f8f7861bcb87d57f462ab359081197b))
* **agents:** handle missing timestamps in agent settings ([b630937](https://github.com/DavidNiessen/termwire/commit/b63093755a0318e964d20373168e627d32b6edd5))
* allow adding Azure integrations with subscription IDs ([c8058f0](https://github.com/DavidNiessen/termwire/commit/c8058f0b516c7245d959bc745e65a161ca297561))
* build on macOS and Android, release 0.1.0 as the first version ([927da2a](https://github.com/DavidNiessen/termwire/commit/927da2aa5962afcb120711afbeceb9f853b2a293))
* **cloud-inventory:** accept comma-separated lists in provider settings ([a1dc1c2](https://github.com/DavidNiessen/termwire/commit/a1dc1c2fd1664035670289f0dbece71de7603a02))
* **core-model:** export timestamps and integration settings to TypeScript ([b8be162](https://github.com/DavidNiessen/termwire/commit/b8be162a2726855a4ecf094ee2e573e36fbbcb2a))
* **deps:** update quick-xml to 0.42 ([c030c14](https://github.com/DavidNiessen/termwire/commit/c030c14a2347739c180b247fe716d6d2d20cfc4f))
* **desktop:** ask for Azure subscription IDs when adding an integration ([bc897ab](https://github.com/DavidNiessen/termwire/commit/bc897ab7532e1e25ace0ab0964e3179c55096519))
* **desktop:** embed the Windows manifest in test executables ([15bbbcf](https://github.com/DavidNiessen/termwire/commit/15bbbcf796a79dbbc3aed94c6660465dfd792ca1))
* **desktop:** embed the Windows manifest in test executables ([1750d3d](https://github.com/DavidNiessen/termwire/commit/1750d3d46db49e96c0453d1b966f74b6dd8e36de))
* **desktop:** export the mobile entry point and silence mobile-only dead code ([cb0ecd0](https://github.com/DavidNiessen/termwire/commit/cb0ecd0f4a0fe58e644b2bc71240928ab854c629))
* **desktop:** link clang's runtime for llama.cpp's Metal backend ([c666ec0](https://github.com/DavidNiessen/termwire/commit/c666ec0243a6823aeaed6d5018684b0b09599b2a))
* **desktop:** report serial consoles as unavailable on mobile ([4f72361](https://github.com/DavidNiessen/termwire/commit/4f72361cf17a320ff84505a0647eeaea5215ddc1))
* get main green (Android entry point, Windows file times, quick-xml advisory) ([d0636b4](https://github.com/DavidNiessen/termwire/commit/d0636b4328952ad830e37ebf7b104664e4c2d97d))
* **hw-keys:** probe HID initialisation before calling ctap-hid-fido2 ([8030498](https://github.com/DavidNiessen/termwire/commit/8030498d0e375e7675b2ac2d20401fded91d561b))
* **importers:** bound user text echoed into warnings ([7f80395](https://github.com/DavidNiessen/termwire/commit/7f80395b452897090291e6b078aded952ee4d4e8))
* **mcp-server:** finish calls in flight when the client closes its input ([3e3fafa](https://github.com/DavidNiessen/termwire/commit/3e3fafafd0a67ac5491af03a3ad42fbf2ea0b285))
* **sftp-engine:** set file times on Windows ([bf07387](https://github.com/DavidNiessen/termwire/commit/bf07387a6b85f0305d524c0ed1f2e3db178dae6b))
* **ui:** keep double-click connect working when the inspector opens ([2014153](https://github.com/DavidNiessen/termwire/commit/2014153c4eed6f585228f971eb8d15b13531ea92))
* **vault:** treat null and absent fields alike when diffing records ([cbce1c6](https://github.com/DavidNiessen/termwire/commit/cbce1c608fb9d6cf606a3ea975f59f4fe8e3610d))


### Performance

* **importers:** bound pattern matching and key lookups ([8ed078d](https://github.com/DavidNiessen/termwire/commit/8ed078d1a9dc21c06770a7570274ca77d3a3e313))
* **importers:** share Host patterns between ssh_config blocks ([66db6fd](https://github.com/DavidNiessen/termwire/commit/66db6fd3331ca365afa5ca7c483cbcae5a2fc5dc))


### Documentation

* add AI agents (MCP) guide ([d6430a5](https://github.com/DavidNiessen/termwire/commit/d6430a5740da0c7a854820e15ad1fa075393de2a))
* add governance, security policy and contribution guidelines ([1801d03](https://github.com/DavidNiessen/termwire/commit/1801d034519a15c4bc77d0e9da28098cd20c3d77))
* add README with features, security overview and build instructions ([f027aa8](https://github.com/DavidNiessen/termwire/commit/f027aa8abf66ecf3545e73669611676097834ffb))
* add security and development documentation ([4916248](https://github.com/DavidNiessen/termwire/commit/491624859bb5cb4b58c29bc0aef76a10c4a4647e))
* add user guide, concepts and FAQ ([b74e604](https://github.com/DavidNiessen/termwire/commit/b74e60498d83250c534c5b0a76a67a7bed80affb))
* describe Android key store, keep-alive and screen privacy ([fa90187](https://github.com/DavidNiessen/termwire/commit/fa90187bfa4cba139f9f460358209153cdb11735))
* describe the lock, logging and terminal settings ([b5a9a59](https://github.com/DavidNiessen/termwire/commit/b5a9a59f4c3cdab53f9c71a915286fd633ed46cd))
* **guide:** drop Azure subscriptions known-gap note ([f855afb](https://github.com/DavidNiessen/termwire/commit/f855afbdb3056886b26ee177b2f4f2611f3a8f32))
* **readme:** drop the Azure import known gap ([b09ec2d](https://github.com/DavidNiessen/termwire/commit/b09ec2d534dfc7e0837432ff46683ad634931647))
* **readme:** generate the README with Readme Studio ([bb8e30d](https://github.com/DavidNiessen/termwire/commit/bb8e30dc9e8a6793ad45c960e5ce6b378ee9a1bb))
* **release:** document the real release workflows and asset names ([495eed0](https://github.com/DavidNiessen/termwire/commit/495eed0c03d8b2cc4d03a778f84beaa52514d22a))
* **security:** describe release verification accurately ([a9d65c2](https://github.com/DavidNiessen/termwire/commit/a9d65c2b825fe876cd29de33d69cba028a6559ed))
* **site:** add AI agents card to the landing page ([b0c9919](https://github.com/DavidNiessen/termwire/commit/b0c991933658b747032cddeec9ce79c53e848bbe))
* **site:** add animated landing page ([79ef5cf](https://github.com/DavidNiessen/termwire/commit/79ef5cf1cb32bd54d166ac11d285f5edf908fe2a))
* **site:** add download page with release detection ([505924d](https://github.com/DavidNiessen/termwire/commit/505924d523e7b1731f83d9ee56c94329169a0e25))
* **site:** add theme, design tokens and site configuration ([2a55aff](https://github.com/DavidNiessen/termwire/commit/2a55affacdce6cc8ac363bb9a247a8eca1ffbbb3))
* **site:** generate llms.txt, Markdown copies and robots.txt ([169d3ff](https://github.com/DavidNiessen/termwire/commit/169d3ffdd973050f14694433bc6eaf3403192677))
* **site:** keep code-group tab titles in Markdown copies ([1ae7d33](https://github.com/DavidNiessen/termwire/commit/1ae7d333431357b432dfb0c2a5b4ac6c40d06e32))
* update the README design with Readme Studio [skip ci] ([aa5472c](https://github.com/DavidNiessen/termwire/commit/aa5472ccd3fbaf86a74c7d80ae7af2cbb2d9cc0e))

## Changelog

All notable changes to this project are documented here. This file is maintained by
[release-please](https://github.com/googleapis/release-please) from
[Conventional Commits](https://www.conventionalcommits.org/).
