<p align="center">
  <img src="assets/icon.png" width="82" height="82" alt="">
</p>
<h1 align="center">Quad</h1>
<p align="center">
  A free desktop music player for your files and favorite services.<br>
  Play local files offline, build one queue and get recommendations on your device.
</p>
<p align="center">
  <a href="https://github.com/egalalpp/quad/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/egalalpp/quad?style=flat-square&amp;label=release&amp;color=7563cd"></a>
  <a href="https://github.com/egalalpp/quad/releases"><img alt="Total release downloads" src="https://img.shields.io/github/downloads/egalalpp/quad/total?style=flat-square&amp;color=377d94"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-39826c?style=flat-square"></a>
  <a href="https://github.com/egalalpp/quad/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/egalalpp/quad?style=flat-square&amp;color=ac703c"></a>
</p>
<p align="center">
  <strong><a href="https://github.com/egalalpp/quad/releases/latest">Download for Windows x64</a></strong> ·
  <a href="docs/demo/quad.webp">Watch the 17-second demo</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="docs/README.ru.md">Russian guide</a>
</p>

![Quad library showing a local album, tracks, playback controls and the upcoming queue](docs/screenshots/library.png)

*These captures use a sample library and English labels for the walkthrough. The v0.4.2 app and installer are in Russian. [Find the matching controls](docs/README.ru.md#controls).*

## Start listening

1. Download the `Quad-Setup-*.exe` installer from [Releases](https://github.com/egalalpp/quad/releases/latest). The Windows installer is unsigned. Check its SHA-256 against the digest on the release page before running it.
2. Choose **Files** on the welcome screen or open **Accounts → Files**. Add a folder, including its subfolders, or select individual MP3, FLAC and WAV files.
3. Open **Library → All music** and play a track. Press **Ctrl+K** to search. Use **+** beside a track to start a playlist.

Your local collection works offline without an account. Quad reads tags and artwork in place. After changing a folder, choose **Refresh**. Removing a source from Quad leaves the original files on disk.

<details>
<summary>Verify the download and check for updates</summary>

Open PowerShell in the folder containing the installer. Replace the example filename with the version you downloaded.

```powershell
Get-FileHash .\Quad-Setup-0.4.2.exe -Algorithm SHA256
```

Compare the result with the SHA-256 for that exact file on GitHub. If they differ, do not run the file. Quad checks for new releases on startup. You can also choose **Check for updates** in Settings.

</details>

## One library, several ways to listen

- **Keep a playlist together.** Put a local recording next to a SoundCloud favorite. Drag tracks into order or choose **Play next**. Quad restores the queue and position on pause when you return.
- **Follow a song.** Put `Distant Suns.lrc` next to `Distant Suns.mp3`. Click the artwork in the player to see synced lyrics, then click a line to jump to it.
- **Rediscover a track.** Open **Stats** to find what you played last month. Filter by source or open a track's history. Listening time excludes pauses and sections you skipped over.
- **Set up your desk.** Choose an output device, adjust the equalizer and set a crossfade from 0 to 12 seconds. On Windows, use the taskbar mini player or control playback from the tray.

| Home · Browse by cover | My Wave · Start a mix |
| :---: | :---: |
| [![Home with a moving wall of album covers](docs/screenshots/home.png)](docs/screenshots/home.png) | [![My Wave with a recommendation and the reason it was selected](docs/screenshots/wave.png)](docs/screenshots/wave.png) |
| **Now playing · Synced lyrics** | **Stats · Listening history** |
| [![Track details and a highlighted line of lyrics](docs/screenshots/track.png)](docs/screenshots/track.png) | [![Monthly listening time, top tracks and artists in the sample library](docs/screenshots/stats.png)](docs/screenshots/stats.png) |

<details>
<summary>Watch the silent walkthrough · 17 seconds</summary>

![Quad moves from the cover wall to the library, synced lyrics, listening stats and My Wave](docs/demo/quad.webp)

</details>

## How My Wave works

Start **My Wave** from a track you like, or choose a source, genre or era. With only local files connected, the entire mix comes from your collection.

1. **Find candidates.** Quad looks for related tracks using your likes, recent listening and the selected sources. With little history it can start from a random selection of local files or suggestions from a connected service.
2. **Rank on your device.** Finishing songs, replaying sections and adding tracks to playlists help shape the mix. An early skip counts more than a late one. Recent listening and time of day also matter.
3. **Build the queue.** Quad filters out disliked tracks and spaces out repeat artists, albums and genres. **Auto** adapts as you listen. **Favorites**, **Mix** and **Discover** give you more control over how familiar the next tracks feel.

You can restore a track under **Settings → Disliked tracks**. To stop learning from listening history, use **Settings → History and Wave learning**. Likes and hidden tracks still apply.

## Privacy

Quad stores your file index, playlists, queue, listening history and recommendation profile on your computer. It does not upload your library or listening history to a Quad server. You can clear history, statistics and learned preferences in Settings while keeping your playlists, hidden tracks and last queue.

| When | What goes online |
| --- | --- |
| App startup or a manual update check | Quad asks GitHub for the latest release. Local playback works if the check fails. |
| Connected services | Providers handle sign-in, library requests, artwork, searches, playback and supported likes. Recommendations can request related tracks or search for artists across services. |
| Yandex Music connected | To identify older downloads, Quad can search Yandex Music using the names of unindexed MP3 files in Quad's download folder. |
| Lyrics | Local files use the adjacent `.lrc` file. For eligible online tracks, Quad can send the artist and title to LRCLIB when provider lyrics are missing. |
| Spotify transfer | Matching searches the selected sources for track and artist names. Choose **Files** to match an exported list locally. |
| Optional features | Discord Rich Presence shares now-playing details with Discord. Enabling Quad Voice downloads a model from Hugging Face. Audio processing runs locally. |

## Optional features

<details>
<summary>Connect SoundCloud or Yandex Music</summary>

Sign in under **Accounts**. Search and My Wave remember their source choices independently. In the Yandex Music library, your own playlists appear under **Playlists**. Liked playlists from other people and saved compilations appear under **Collections**.

Both integrations use unofficial interfaces that may change. Playback, previews and downloads depend on your account, the catalog and the provider's terms. Where permitted, use the download button to save a track with available tags, artwork and lyrics. Choose the destination folder in Settings.

</details>

<details>
<summary>Transfer a Spotify playlist</summary>

Under **Accounts → Spotify**, open a `Playlist` or `YourLibrary` JSON file from your Spotify export. For account import, supply a client ID from the [Spotify Dashboard](https://developer.spotify.com/dashboard) with `http://127.0.0.1:43859/callback` as the redirect URI.

Choose the source to search, select **Match**, review the results and save a Quad playlist. Only matched recordings play. Spotify provides the list and the selected library provides the audio. [Spotify developer policy](https://developer.spotify.com/policy)

</details>

<details>
<summary>Play YouTube Music links or connect a library</summary>

Paste a track link into Search or **Accounts → YouTube Music**. For playlists, music likes and catalog search, enable YouTube Data API v3 in [Google Cloud](https://console.cloud.google.com/apis/credentials). Create a desktop OAuth client, select its JSON file in Quad and grant read access in the browser.

Type to filter loaded likes or press **Enter** to search the catalog. Only embeddable videos play. The [YouTube player](https://developers.google.com/youtube/iframe_api_reference) uses a separate visible window and pauses when minimized.

</details>

<details>
<summary>Adjust vocals with Quad Voice (beta)</summary>

Enable **Quad Voice** in Settings to download the [Inst Main model](https://huggingface.co/seanghay/uvr_models/blob/main/UVR-MDX-NET-Inst_Main.onnx) (52.8 MB). Quad checks its SHA-256 before use. Turn the option off to cancel the download.

Open a local or downloaded track and select **Quad Voice**. Processing starts at your current position. Once the first section is ready, adjust the vocal level from 0 to 100%. Windows x64 tries DirectML on the GPU first and can fall back to the CPU. Results vary by recording.

Files are limited to 200 MB and 12 minutes. Seeking beyond processed audio temporarily plays the original. Select **Original** to stop processing. Settings lets you remove the model and cached audio. Crossfade is disabled for Quad Voice, previews and YouTube videos.

</details>

## Make it yours

Drag the panel dividers to resize the sidebar and queue. In Settings, change the accent color, resize the lyrics or turn off the animated background. See [keyboard shortcuts and accessibility options](ACCESSIBILITY.md).

To adapt the player itself, start with the [project layout and build instructions](CONTRIBUTING.md#project-layout).

With Node.js 24 and npm installed, run these commands from a clone of the repository.

```sh
npm ci
npm start
```

Run `npm test` to check your changes. See the [roadmap](ROADMAP.md), [changelog](CHANGELOG.md) and [contributing guide](CONTRIBUTING.md). Please [report security issues privately](SECURITY.md).

## License

Quad's source code is available under the [MIT License](LICENSE). You can use, modify, distribute and sell your own builds. Keep the copyright and license notice with copies or substantial portions of the software. [Third-party components](docs/third-party.md), service content and music retain their own terms.
