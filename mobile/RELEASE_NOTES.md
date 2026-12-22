## Glimpse 0.3.0 · Media3 preview

- In Clip information or Review clips, choose **Preview on phone** for 1–365 ready videos. Streams originals where available, which can use significant data. Shared entries use playback copies unless the uploader enables **Share original with project** from Clip information. This grants active members access to the complete original, including footage outside the trim and embedded metadata. Stop sharing to revoke future requests. This requires the updated server with migration 0009. Shared originals are preview-only in the app. The normal editor remains the default.
- For your own originals, **Render silent test** makes a temporary MP4 on the phone. Keep Glimpse open. Use **Share silent test** to keep a copy. Use the server for photos, music, audio mixing, titles and styled output.

- Tap the info icon on a saved video to see its selection, source details and latest processing result. Admins can check HDR, rebuild playback or regenerate thumbnails for that upload across its projects. Update the server and worker together. Some details need a recent source processing record.

- The standard editor opens by default and starts uploading the original while you trim online. For clip-only export, select **Use native video editor** before recording or picking from the phone gallery.
- Swipe to move the selection or jog it by 0.1 seconds with − and +. Drag either gold handle to trim that end. Hold near the edge to extend beyond the quick presets, up to the source or server limit.
- The filmed date prompt pauses the preview until you choose a date. Tap the duration on the preview to enter a custom length.
- The Android preview can play silently when another app holds audio focus. This does not mute the saved video. The player retries if frames stop advancing.
- Loop, mute and change the length locally. In the native editor, choose **Next** to start the original upload and add a note. **Adjust moment** reopens the selection without starting a second upload.
- Cancelling in the native editor leaves the video on your phone. Switching to the standard editor, including automatic fallback on a playback failure, starts the usual background upload.
- In the native editor for new camera and gallery videos, turn on **Upload selected clip only** before choosing **Next**. Confirm the export and keep Glimpse open until Note & mood appears. Glimpse uploads the short MP4. Muting removes audio from that export.
- In this mode the original stays on your phone. Future edits are limited to the uploaded clip. Cancelled or failed exports do not start an upload. To upload the original instead, turn off clip-only mode.

- Save phone videos while disconnected in an already signed-in session. Home shows queued entries. Reopen Glimpse when connected to resume unfinished work. After one online session on this build, launch offline to add videos to active projects. Reconnect from Home to verify your account and resume the queue. Signing out clears offline access.
- Pending videos use internal storage by default. Choose a writable local folder under Profile → Temporary upload storage to use an SD card or USB drive. Temporary files in a shared folder are visible outside Glimpse. Keep the drive connected until upload and cleanup finish.
- The app keeps a temporary copy while upload is pending, then removes it when the server confirms receipt. Gallery originals are untouched. Removal from a disconnected drive may be delayed until a later app start with the drive attached.
