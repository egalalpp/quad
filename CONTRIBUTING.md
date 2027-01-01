# Contributing to Quad

A useful contribution can be as small as a missing tag example or a clearer setup instruction. Check the [open issues](https://github.com/egalalpp/quad/issues) and [roadmap](ROADMAP.md) before starting a large change. Our [community guidelines](CODE_OF_CONDUCT.md) cover feedback, privacy and reporting problems.

## Report a problem

- [Report a bug](https://github.com/egalalpp/quad/issues/new?template=bug_report.yml) with the Quad version, operating system, music source and the shortest steps that reproduce it.
- [Suggest a feature](https://github.com/egalalpp/quad/issues/new?template=feature_request.yml) by describing what you were trying to do and how the change would help.
- Use [private reporting](SECURITY.md) for security or privacy issues. Remove account names, personal paths, listening history and credentials from examples.

## Run locally

Use Node.js 24 and npm, as in the [Windows build workflow](.github/workflows/windows-installer.yml). To contribute, fork the repository and clone your fork. To experiment locally, clone the project directly.

```sh
git clone https://github.com/egalalpp/quad.git
cd quad
npm ci
npm test
npm start
```

Start with a small folder of test tracks you have permission to use. You can exercise playback, playlists, synced lyrics and My Wave without connecting a service. To test synced lyrics, give an audio file and a timestamped `.lrc` file the same base name.

## Project layout

| Area | Where to start |
| --- | --- |
| Desktop windows, tray and communication with the UI | [Main process](src/main.js) and [preload bridge](src/preload.js) |
| Views, controls, sound and appearance | [Renderer](src/renderer/) and [entry page](src/renderer/index.html) |
| Local files and online sources | [Provider registry](src/providers/index.js) and [file reader](src/providers/files.js) |
| Combined library and playlists | [Library](src/unified.js) and [playlists](src/playlists.js) |
| My Wave | [Candidate sources](src/wave/service.js), [listening preferences](src/wave/taste.js) and [ranking](src/wave/algorithm.js) |
| Playback history and reports | [Listening log](src/renderer/listening.js) and [statistics](src/renderer/stats.js) |
| Quad Voice | [Model download](src/voice-model.js), [processing](src/voice-engine.js) and [cache](src/voice-cache.js) |
| Automated checks | [Test suite](test/) |

### Change the player

For a visual change, try [appearance settings](src/renderer/appearance.js) or [styles](src/renderer/style.css). To experiment with the balance between familiar and new songs, edit `MODES` in the ranking module and run `node --test test/wave.test.js`.

For a new music source, implement the methods in `REQUIRED`, register the provider in `services` and test it with `node --test test/providers.test.js`. Add only the media hosts it needs to the renderer's content security policy. Keep service credentials out of the renderer and document any new network requests. Check the provider's terms before submitting.

## Submit a change

1. Create a branch from `main` in your fork. Keep the change focused and follow the style of nearby code.
2. Add a regression test when practical. Run `npm test` and try the affected flow in `npm start`. For player changes, check playback, seeking and queue restoration after a restart.
3. Review `git diff` for credentials, exports, music files and build output. Update the relevant documentation if the behavior changed.
4. Open a pull request against `main`. Explain the problem, how you tested it and any remaining limitations. For UI changes, include a screenshot with sample data.

## Package the app

| Command | Output |
| --- | --- |
| `npm run package` | Unpacked Windows x64 app in `dist/Quad-win32-x64/` |
| `npm run dist:win` | Windows installer in `release/` |
| `npm run dist:mac` | Experimental arm64 and x64 disk images built on macOS |
| `npm run dist:mac-on-windows` | Experimental Mac ZIP archives assembled on Windows |

Windows x64 is the published target. The Mac build paths are unverified on hardware. Check native dependencies on each target before sharing a build. See [third-party components](docs/third-party.md) for redistribution notes.

## Maintainer release checklist

1. Update the version in `package.json` and `package-lock.json`, run the tests and add an entry to [CHANGELOG.md](CHANGELOG.md).
2. On GitHub, run **Actions → Windows installer → Run workflow** on `main`. The workflow packages the installer, checks the packaged Quad Voice runtime and creates a draft release.
3. Check the commit, tag `vX.Y.Z`, installer name `Quad-Setup-X.Y.Z.exe` and SHA-256. Test the installer and write release notes that also read well as plain text in the update dialog.
4. Publish the verified draft as the latest release. Confirm the [latest release link](https://github.com/egalalpp/quad/releases/latest) and check for updates from an older build.
