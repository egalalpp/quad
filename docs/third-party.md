# Third-party components

The [MIT license for Quad](../LICENSE) covers the project's own code. Dependencies, fonts, model weights and content from music services have separate terms.

| Component | Purpose | License information |
| --- | --- | --- |
| [Electron](https://github.com/electron/electron) | Desktop runtime | MIT. Keep Electron's license and bundled Chromium notices with the runtime. |
| [Koffi](https://www.npmjs.com/package/koffi) | Native desktop integration | MIT |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Quad Voice inference in Node.js and WebAssembly | MIT. Native packages include additional runtime components with their own notices. |
| [Inter](https://github.com/rsms/inter) and [Unbounded](https://github.com/googlefonts/unbounded) | Interface and lyrics fonts distributed through Fontsource | SIL Open Font License 1.1 |
| [UVR-MDX-NET Inst Main](https://huggingface.co/seanghay/uvr_models/blob/main/UVR-MDX-NET-Inst_Main.onnx) | Optional vocal separation | Downloaded separately when enabled. Check the original model terms before redistributing weights. |

The [lockfile](../package-lock.json) records the exact packages used in a build. When redistributing binaries, review the notices in those packages and the runtime for the target platform. This overview does not replace them.

Music, lyrics, artwork and service trademarks belong to their respective owners. Connecting a service or transferring a playlist does not grant rights to redistribute its catalog. The [screenshots and demo](../README.md#one-library-several-ways-to-listen) use fictional track metadata, original sample artwork and simulated listening history.
