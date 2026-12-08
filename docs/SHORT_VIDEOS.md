# Short videos (Reels and Shorts)

> **Recorded since 2026-11-24.** Videos are made with the [product-video](../.claude/skills/product-video/SKILL.md) skill's method: see [Recording](#recording) and [src/lib/video/render/README.md](../src/lib/video/render/README.md). The AI-clip path (Veo, through the AI Gateway) was removed on 2026-11-25, with the columns only it used (migration `0065_post_videos_recorder_only`). `VIDEO_GENERATION_ENABLED` in `src/lib/video/formats.ts` switches videos off.

The app makes short vertical videos for **Instagram Reels**, **YouTube Shorts** and **Facebook Reels**. Each video post is a script drafted from an idea and a video **recorded on the server** from that script: the hook and up to two of its lines as pictures made like the identity's own posts (words included, as its posts set them), the other lines as type in the format of its recent posts (story slides, kinetic type, meme, poster or editorial), blended into each other, in its Brand Theme and the look of those posts, 9:16, 1080×1920 MP4, usually 15 to 30 seconds, silent, published through Buffer like every other post.

- [Short videos from your own media](#short-videos-from-your-own-media)
- [How a video post is made](#how-a-video-post-is-made)
- [Recording](#recording)
- [Cost](#cost)
- [Publishing](#publishing)
- [Setup](#setup)
- [Operating it](#operating-it)
- [Tests](#tests)
- [Troubleshooting](#troubleshooting)

| Where | What |
| --- | --- |
| `src/lib/video/formats.ts` | The three video formats and their spec (pure data, also used in the browser) |
| `src/lib/video/models.ts` | The provider and model names stored on each video row |
| `src/lib/video/render/` | The recorder: script → plan → brand page → recorded, encoded MP4 ([its README](../src/lib/video/render/README.md)) |
| `src/lib/video/providers/` | `recorder.ts`: loads the brand and the look, records one video at a time |
| `src/lib/video/look-source.ts` | The format and look of the identity's own recent posts, chosen once per platform |
| `src/lib/video/scenes.ts` | Pictures for the hook and up to two lines, made like the identity's posts (`makeLookSlides`, src/lib/carousel/look.ts) |
| `src/lib/video/post-video.ts` | Starting, recording and storing a post's video; what publishing reads |
| `src/jobs/videos.ts` | `runVideoFinishing`, the background pass that records videos nobody is watching |
| `src/app/api/posts/[id]/video/route.ts` | GET (the state) and POST (Record video) for the post page |
| `src/app/api/publishing-media/video/[file]/route.ts` | Serves a ready video to Buffer |
| `src/components/video/video-panel.tsx` | The video card on the post page |
| `post_videos` (migrations `0056_post_videos`, `0065_post_videos_recorder_only`) | One row per recording |

## Short videos from your own media

**Posts → Short video** (`/posts/new/short-video`, also linked from Create from media) turns the user's own clips and photos into one short video per platform, edited rather than recorded. Code: `src/lib/video/edit/`.

| Where | What |
| --- | --- |
| `src/lib/video/edit/plan.ts` | The edit plan: sources, moments (trim, words on screen, transition, focus), shape, fit, caption style, music, sound. Limits and `cleanPlan` (everything the browser sends is held to it). Pure, also used in the browser |
| `src/lib/video/edit/moments.ts` | The first edit, from the AI's moments (frame numbers) and where each clip holds still |
| `src/lib/video/edit/render.ts` | ffmpeg only: each moment cut into a clip in the video's shape, joined with `xfade`/`acrossfade`, music looped, ducked under the clips' sound and faded out |
| `src/lib/video/edit/captions.tsx` | The words on screen as transparent PNGs (satori, the Brand Theme's heading typeface and colours), laid in the moment's `captionBox` (in the band over a zoomed or fitted clip, shrunk to as little as 62% to fit it, else where words usually go). The renderer fades them in after the transition into the moment and out before the one out of it (`captionTiming`), so two moments' words are never on screen together. The type's proportions (`CAPTION_TYPE`), the colours (`captionColors`) and the highlighted last words (`splitEmphasis`) live in `plan.ts`, so the preview sets words the same way |
| `src/lib/video/edit/music.ts`, `public/music/` | The music library: loops synthesised by `scripts/make-music-library.ts`, free to publish |
| `src/lib/video/edit/edited-video.ts` | Starting, rendering (lease, retries, one per process at a time), state and re-editing a post's edited video |
| `src/lib/video/edit/service.ts` | Reading every file for the AI, and making the posts |
| `src/app/api/media-posts/short-video` | Step two: the AI reads the files and plans the video |
| `src/app/api/posts/[id]/edited-video` | GET (state and edit, polled) and POST (make the edit again) for the post page |
| `src/components/video/short-video-editor.tsx` | The editor and its in-browser preview |
| `src/components/video/edited-video-panel.tsx` | The video card on the post page |

**The flow.**

1. The user adds up to 10 clips (MP4, MOV) and photos (JPEG, PNG, WebP), 400 MB in all, uploaded straight to the bucket as Create from media's are, and picks platforms and each one's shape: Instagram and Facebook (Reels) 9:16, YouTube (Shorts) 9:16 or 1:1, LinkedIn 1:1/9:16/16:9, X 16:9/1:1/9:16, Threads any (`PLATFORM_ASPECTS`).
2. **Plan video with AI** (`analyzeShortVideo`): each file is read one at a time (a clip downloaded, framed where it holds still, let go), 16 pictures in all for the clips (a share each by size, at least two) plus one per photo. **One model call**, the same `media_post` skill Create from media uses, writes the caption per platform and, in the same answer, a `reel`: 3 to 8 moments, each a frame number with 2 to 7 words on screen and how long it stays up, and the music's mood (`ReelSchema`). That is a few hundred more output tokens and no call of its own. `buildDefaultPlan` turns it into the first edit: each moment is the stretch of its clip around its frame, kept inside the still stretch it sits in when that is long enough; a photo no moment uses is added at the end; music from the mood; the clips' sound kept (music at 25%) when they have any. The plan zooms (`zoom`) when most of its time comes from files that cropping would cut more than 40% of (`defaultFit`: `fill` keeps only the middle third of a 16:9 screen recording in a 9:16 Reel, enlarged 1.78× and soft); otherwise it crops (`fill`). `zoom` lays the clip across the frame's safe middle (`zoomBand`: below a band for the words, above the buttons Reels lay over the bottom 24%), at full width, its sides cropped at the moment's focus: a 1080p 16:9 clip keeps about 64% of its width and is scaled down, not up, so it stays sharp. Each moment's focus comes from the model (`reel.moments[].focusX`, where across the frame its subject is). The first plan is made in the tallest shape a picked platform needs (the one the editor shows first), and a post made in another shape gets `zoom` instead of `fill` when `fill` would crop that shape too much (`regeneratedPlan`): an X video and an Instagram Reel from one edit are each filled as their shape needs.

   **A clip someone speaks over** (a voice-over, a talk) is cut as a shorter version of itself, not a remix. The inspection reads where its sound pauses (`readPauses`: loudness every 50 ms, a pause 0.25 s or more and 15 dB under the voice's usual level, so a voice over quiet music still shows its pauses) and calls it narrated when it pauses at least 6 times a minute (`isNarrated`; music hardly ever does). The model is told so and picks 3 to 5 frames, earliest first, with one hook title and no other captions, and says whether the clips show words of their own (`reel.ownWords`). `narratedCut` then makes each of its moments whole phrases around its frame (`phraseWindow`: from pause to pause, 3 to 9 s, a breath of pause either side), plays them in the order spoken, joins overlaps, takes a first moment that starts within 5 s of the clip's first words back to them, joins them with cuts (a fade would blend two voices), drops the model's later moments while it runs over 35 s (never the hook or the last), puts the hook title on the first moment only, adds no library music, and shows a wide clip whole (`fit`) unless the model said it has no words of its own (`zoom`). Without a `reel`, the lead and supporting features' frames are used, else every frame.
3. **The editor**: moments are reordered, removed, added from any file, trimmed (two handles on the clip), captioned, given a transition (cut, fade, slide, zoom, wipe) and a focus (which part of a clip of another shape stays in the frame). For the whole video: shape, fill (crop), zoom (big across the middle) or fit (whole, blurred edges); with zoom and fit a moment's words go in the band over the clip, clear of it and of any words it holds (`captionBox`), caption style (label or big words), music (a library track, the user's own MP3/M4A/AAC/WAV up to 25 MB, or none), its volume, and whether the clips keep their sound. "Keep in frame" shows only for a file the shape crops. The preview plays the edit from the files in the browser, at no cost, laid out, timed and joined by the same rules as the video: blurred backdrops (drawn small from the playing clip, as the renderer does), photos panned as `photoPan` says, words in the brand's colours fading as `captionTiming` says (typed words show as they are typed), each moment coming in over the last 0.4 s of the one before as its transition has it, and the music faded and lowered under the clips' own sound. It differs only in the typeface (the app's) and where two moments of one clip follow each other (a cut: one player per file).
4. **Save and make video** (`createShortVideoPosts`): one post per platform, saved as a **draft** (the video is watched before it is approved), each with its own copy of every file and the music under its storage prefix and its edit in its own shape, stored as a `post_videos` row (`provider: 'editor'`, the plan as its `prompt`). The uploads are then deleted. The post's payload says `upload: { kind: 'video', edited: true, … }`, so the post page shows the edited-video card, and Regenerate writes from the stored analysis as for any post from media.
5. **Rendering** is the recorder's lifecycle (`generating → ready`, lease on `last_checked_at`, three attempts, 30 minutes, after the response, by the post page's poll or the job pass), with `advanceEditedVideo` for editor rows. No browser: ffmpeg, the typefaces and the music only. Posts made together with the same edit in the same shape render once: the others copy the file (`metadata.renderKey`, which starts with `RENDER_VERSION`: raise it whenever the renderer's output changes, so no edit is copied from a video the old renderer made). Each clip runs a whole number of frames and holds its last frame if its picture ends early, and the join places every transition by whole frames, written down, with each clip's last frame held a second longer: a transition that falls even a microsecond past a clip's last frame (a cut is a one-frame fade) otherwise makes xfade drop the rest of the picture while the sound runs on. Transitions are xfade's `fade`, `slideleft` (a push, as the preview slides) and `wipeleft`; a zoom is a fade with the incoming moment settling from 1.25× (`zoompan`), as xfade's own `zoomin` dives into the middle pixel. A photo in `fill` is drawn 1.12× the frame and pans 6% of the frame's width around the moment's focus (`photoPan`). Music with no clip sound under it is mixed in place of the clips' silence; the user's own music is first brought to the library's -16 LUFS (`loudnorm`), so the volume means the same for both. Clips are cut near-lossless (CRF 12; they live in /tmp a minute) and only the join is compressed for real (CRF 17, preset `fast`, capped at 12 Mbit/s), scaled with lanczos: one generation of loss, and well above the bitrate Instagram and YouTube compress to again. Locally a 30-second video takes well under a minute; on one Vercel CPU expect one to two.
6. **On the post**: the video plays in the post's preview where its image would go (every platform's preview, as for a post made from one uploaded video: the video card reports it through `onPreviewVideo`), and in the video card, which downloads it; **Edit video** opens the editor on the post's own files and **Make video** renders the new edit as the next version (the old one stays until it is ready). **Regenerate video** makes the current edit again as the next version, always rendered anew (never copied from an earlier render, so it picks up renderer fixes and the brand's current fonts and colours). It keeps the moments, words and music, and switches a `fill` edit to `zoom` when `defaultFit` would (`regeneratedPlan`), which is how a video made before that default is fixed; the card says so when it will. When the reviewer never changed the edit, it also reads the sound of each clip again and, for one someone speaks over, cuts it as a new plan would (`narratedCut`). Each post's video is edited on its own. Publishing is unchanged: the newest ready video goes out, with `isAiGenerated: false` (the user's own footage).

**Cost**: the planning call as Create from media's (about $0.07 to $0.10 for 16 pictures) plus the `reel` tokens; rendering and the music cost nothing.

**Limits and known gaps**: no speech-to-subtitles yet (the transcription model in use gives no timestamps); HDR (HLG) phone video is converted to SDR without tone mapping, so it can look flat; a shared link is not accepted here (upload the files); `instagram`, `facebook` and `youtube` keep their usual formats (`instagram.caption` and `facebook.post` go out as Reels with a video, `youtube.short` as a Short).

**Try a render without the app**: build a plan with `cleanPlan` and call `renderEdit` with local files (its `openSource` and `caption` are arguments), as `src/lib/video/render/scripts/sample.ts` does for the recorder.

## How a video post is made

1. **Create posts → Short video.** The reviewer picks one or more of the three platforms. `draftSelectedIdeas` (`src/app/(app)/ideas/actions.ts`) writes them to the idea's `target_formats` and to `suggested_media.videoFormats`. Video formats do not have to be turned on in Preferences.
2. **Drafting writes the script.** The video formats are not in `CREATABLE_FORMATS`, so Preferences, ideation and **Add a version** never offer them. `formatsToDraft` drafts one only when the idea's `videoFormats` names it, so an older idea that targets a Reel does not draft a video. The script (`structure: 'script'`, format version 3 for Reels and Shorts, 2 for Facebook Reels) has 3 to 6 shots, each with a line (`say`, the caption) and 2 to 6 words of `onScreenText` (the slide's headline), about 15 seconds of words in all, plus a caption, hashtags and, for a Short, a title of up to 100 characters. Version 2 scripts were for an 8-second AI clip with no overlay text. A video post gets no generated image.
3. **The video starts on its own.** Once drafting has saved the posts, `startDraftedVideos` (`src/lib/ai/pipeline/drafting-run.ts`) starts a video for each Reel and Short, in parallel. If a video cannot start (no bucket), the post is still saved and its page offers **Record video**.
4. **It is recorded in the background**: after the response that started it, or by the next page poll or job pass (see below).
5. **The reviewer can record it again** from the post page: **Record again** records the script as it is now. The current video stays until the new one is ready.

## Recording

```
generating ──► ready ──► superseded   (when a newer video is ready)
     └──────► failed
```

- **Start** (`startPostVideo`): the script is planned into cards and slides (`planVideo`, `render/plan.ts`) and the plan is stored as the row's `prompt`, so a recording that is tried again films the same thing. The row is inserted first: the partial unique index `post_videos_one_running_uq` (one `generating` row per post) is the claim, so a double click or a second tab gets `already_running`. The recording then runs **after the response** (`after()`), so the request answers at once.
- **Record** (`record` in `post-video.ts`): claims the row with a lease on `last_checked_at` (6 minutes, longer than any function runs), counts the attempt in `metadata.renderAttempts` (in SQL, reading the metadata back, so pictures another process stored are never lost), first makes the scene pictures once (see [Scene pictures](#scene-pictures); not counted as an attempt, and handed back for the next poll or pass to record when they took over 100 seconds), then renders (brand theme, typefaces, logo and look loaded by `providers/recorder.ts`; one recording per process at a time), stores the MP4 under the post's prefix and marks it `ready` with its real length, superseding older ready rows in the same transaction. A page poll that finds a row not yet claimed records it in the background; so does the job pass (`runVideoFinishing`, every minute from the scheduler and on every `/api/cron/jobs` call, beside the publishing pass), which starts no recording after 140 seconds so it ends inside its function's 300.
- **On Vercel**, only `/api/posts/[id]/video` and `/api/cron/jobs` carry the browser and ffmpeg (`next.config.ts`). A recording started elsewhere, such as by drafting inside another function, finds no ffmpeg and is left before anything is claimed or spent (`canRecordHere`), or, finding no browser, is handed back (the lease and attempt are released) for one of those routes to pick up: the post page when it is opened, or the next cron call.
- **Gives up** after 3 started attempts, or 30 minutes; a render that fails (bad plan, the browser or ffmpeg failing) fails the row with the reason, and the page offers **Try again**.
- **Rows from before** (an AI clip, `provider` other than `recorder`) still play when ready; one still running is failed with "a video model the app no longer uses" (by migration `0065`, and by `advance` if one slips through).

Deleting a post deletes its `post_videos` rows (cascade) and its files, which sit under the post's bucket prefix.

A recording takes about 25 to 40 seconds of the function's time (about a minute with pictures or in the photo look, whose moving pictures are captured every frame, and whose clips are encoded again when joined with transitions). Making the scene pictures takes about 2 to 3 minutes more, before it.

### Scene pictures

Every scene of a video used to be the brand's type over a template, and with only a few example images saved, the same photo came back slide after slide. Now (`src/lib/video/scenes.ts`, `makeSceneImages`):

- **The hook and up to two lines get a picture of their own** (`pickSceneSegments`: the hook always, then lines spread through the middle; `MAX_SCENE_PICTURES = 3`, a cost cap the user chose). Each is one 1080×1920 image made the way a carousel is made like the account's posts (`makeLookSlides` in `src/lib/carousel/look.ts`): one art-director call (`look-series`) picks 1 to 3 example posts and sets the set's look; the hook's picture is drawn first and attached to the others so they match; each is drawn by the image model with the scene's exact words set into it as the account's posts set theirs, read back by a vision check (`look-review`) and drawn once more when the check finds problems; the brand's real logo is laid on by code. What each picture shows comes from the script's `show` line for that shot (`visual` in the plan).
- **For a video**, the art director is told the set is the scenes of a vertical video (`SCENES_DIRECTION`): words in the middle of the frame, between about a sixth and two thirds down, clear of the buttons and caption Reels and Shorts lay over the top and bottom; each scene a different moment, framed differently. The image model is told the same (`SCENE_NOTE`, `medium: 'video'` in `seriesLines`: "scene N of one short vertical video", no numbers, player controls or swipe hints). The logo goes top-left whenever the examples keep one, whatever corner they use, as the lower corners sit under the buttons.
- **A picture whose words came out wrong is left out** (`isBlockingLookIssue`: wrong text, a claim the post doesn't make, another brand's mark, still there after the second try); that scene is set in type. Smaller flaws are kept and listed in `metadata.sceneIssues`.
- **The other scenes** are type in the look's format (slides and memes play as kinetic type, whose layouts need no number or photo), set white over one of the pictures cropped, blurred and darkened (`backdropKeys`: never the picture shown just before or after it), key words in the brand's colour as the pictures set theirs. No old post photo is shown, and no scene shows a number or a dot pattern.
- **Every scene is its own clip**, the pictures moving slowly (zoom in, out, up or across, a different move each), joined by `xfade` transitions (crossfade, smooth wipe or push, a different one each time; `TRANSITIONS`) and encoded again once.
- **Made once per video** and stored under the post's bucket prefix; their places are kept in `metadata.scenes` (`{ key, url }`), so a later attempt records with them and nothing is paid twice. Record again makes new ones. With no example posts (`visual_examples`), no AI key, a spending limit or a model failure, there are no pictures and the video is type only, with the reason in `metadata.sceneError` and the video's warnings.
- **Measured on 2026-11-25** (Swiggy, three pictures): 141 and 188 seconds, $0.31 and $0.49, the difference being second tries after the check.

### The look

Before recording, `videoLookFor` (`src/lib/video/look-source.ts`) chooses the video's format and look; `src/lib/video/render/look.ts` holds their type and rules, `page.ts` draws them and `record.ts` plays them.

- **The format: built like their recent posts.** Two identities that post differently get differently built videos, not one layout in other colours. The skill picks one of five structures (`VIDEO_FORMATS`; `formatRhythm` says how each plays):

  | Format | For feeds of | How it plays |
  | --- | --- | --- |
  | `slides` | carousels, tips, lists, explainers; and anyone nothing is known about | title cards, slides under story bars, caption badge, fades |
  | `kinetic` | punchy one-liners, bold text graphics, hype | no cards: a few huge words pop in one by one, placed differently slide by slide, slides alternate colours, joined by transitions |
  | `meme` | memes, trend riffs, relatable jokes | a band of casual text on top, one of their photos filling the rest; needs a photo (else kinetic) |
  | `poster` | branded graphics, offers, hiring, events, infographics | each slide a designed graphic: framed photo of theirs when there is one, body line, contact bar with the footer; pushed in |
  | `editorial` | quotes, reflections, premium brands | centred quieter words between thin rules, caption under them, slow fades |

  No format numbers its slides, and only story slides keep a background pattern. Key words stand out where their images mark words (`highlight`: a `marker` box or the accent `color`, picked by `emphasisOf`: numbers, else the closing words). Their photos too small to fill a frame are shown whole over a blurred copy of themselves, and no photo is shown twice. With [scene pictures](#scene-pictures), these formats set only the scenes without a picture.

- **Brand Theme first.** Its set colours (primary, accent, background), typefaces, logo, footer and, once saved, background pattern (Auto leaves it to the look) are used as they are. Its image style picks the template where a video has one to match (`brandedLook`): Minimal Graphic Design → minimal; Photorealistic → photo when there are photos; Like my posts, Illustration and 3D → the look's own.
- **The rest from their posts.** The `video_look` skill (`src/lib/ai/skills/video-look`, Sonnet at low effort, vision) reads the profile analysis (`platform_insights`: summary, visual identity, formats, tone, captions), up to 15 of the recent posts that analysis read (`platform_insights.posts`: kind, date, shape and opening words, newest first) and up to 6 example images (`visual_examples`, via `loadLookExamples`) and returns a format, a template (`cards`, `bold`, `minimal`, `photo`: the colours), colours, text case, caption style (badge or subtitles, for slides), pace, highlight and which images are photos to show. `cleanVideoLook` keeps only usable values, and the theme makes every pairing readable.
- **Whose posts.** The video's platform; else Instagram ↔ Facebook; a YouTube Short reads Instagram, then Facebook (`scriptInsightsSource`). The look alone may also read any other analyzed platform's visual identity, since a brand looks alike everywhere (`lookInsightsSource`).
- **Once, then reused.** The look is stored in the video's metadata (`look`, `lookStamp`, `lookFrom`, `template`, `format`). The stamp hashes the analysis, its posts, the example images, the brand colours and the platform (version 2 since formats came in, so every identity's next video chooses afresh); a later video with the same stamp takes the look from there (or from memory in the same process) without a model call. About $0.01 per call, recorded in `ai_usage` (stage `video_look`) against the post.
- **Never fails a video.** No analysis and no images, no AI key, a spending limit or a model error: the default look, with a warning in the metadata.
- **The script follows too.** For video formats, `renderInsightsForVideo` (`src/lib/profile-insights/render.ts`) gives the writer the same analysis, including how their posts look and what they post, so on-screen words are set the way their posts set words. Prompts for other formats, and for identities with nothing learned, are unchanged.

## Cost

- **Scene pictures** cost about $0.30 to $0.50 a video (three images at about $0.06 each, the art direction, the checks and any second tries), recorded in `ai_usage` against the post (image and review stages), so they show on its cost card. A spending limit stops them, and the video is recorded in type only.
- **Recording costs nothing**: no model makes the video, and spending limits don't stop it.
- **Matching the look of their posts** is one `video_look` model call (about $0.01) the first time per platform, recorded in `ai_usage` against the post, so it shows on the post's cost card ([POST_COST.md](POST_COST.md)). Later videos reuse the look (see [The look](#the-look)).

## Publishing

`instagram.reel`, `facebook.reel` and `youtube.short` are in `PUBLISHABLE_FORMATS` (`src/lib/publishing/platform.ts`), and YouTube is a Buffer network (Shorts only). A video post goes out as its caption and hashtags (`videoCaptionText`), with its newest ready video as the one asset; the script is what the video says.

| Network | Buffer `metadata` | Largest video |
| --- | --- | --- |
| Instagram | `{ instagram: { type: 'reel', shouldShareToFeed: true, isAiGenerated: true } }` | 300 MB |
| Facebook | `{ facebook: { type: 'reel', firstComment } }` | 1 GB |
| YouTube | `{ youtube: { title, categoryId: '22', madeForKids: false, isAiGenerated: true } }` | 1 GB |

A Short's title is the script's title, or else its opening line, cut to 100 characters.

Reels and Shorts are still sent with `isAiGenerated: true`, as when every video was an AI clip. A recorded video is text slides whose words an AI drafted, not AI-generated footage; whether to keep the label is a product decision, made in `src/lib/publishing/buffer/provider.ts`.

**Buffer downloads the video from the app, not from the bucket.** The asset URL is `/api/publishing-media/video/<token>.mp4` on `PUBLISHING_MEDIA_URL` (or `BETTER_AUTH_URL`), signed with the same media token as images. Its subject has a `video_` prefix, so an image token never opens a video and a video token never opens an image. The route answers `HEAD` from the database and streams `GET` from the bucket, byte ranges included. A presigned bucket URL does not work: it is signed for GET only, Buffer's HEAD gets 403, and Buffer refuses with "Video could not be read from its URL".

Checks before sending:

- **Queueing** (`requestPublication`) refuses a video post with no ready video: "This Instagram Reel has no video yet. Record its video on the post, then publish it."
- **Publishing** checks again, and also refuses a video over the network's limit.
- **Auto-publishing** skips video posts until their video is ready.

**Not yet verified against live Buffer:** the video publish itself, the YouTube service name `youtube`, the metadata enum casing, and whether streaming a ~7 MB clip through a Vercel function stays within its response limits. A local publish can't test it: the local bucket is private and Buffer can't reach localhost. Try it on a deployed instance with test accounts before relying on it.

## Setup

1. **Environment**
   - Recording needs no key. It needs a browser and ffmpeg, which install with the dependencies; `CHROMIUM_PATH` and `FFMPEG_PATH` override them (see [the recorder's README](../src/lib/video/render/README.md#requirements)). Vercel needs Node.js 22.17 or later.
   - `AI_GATEWAY_API_KEY`: for drafting the scripts, as for every post, and for matching the look of their posts (without it, videos use the default look).
   - `STORAGE_BUCKET` (and the bucket credentials images already use): required. Videos are never kept inline, so without a bucket the app says videos can't be made.
   - `VIDEO_MODEL` is no longer read; remove it where it is set.
   - `YOUTUBE_PUBLISHING`: `buffer` (the default) or `off`. When on, YouTube appears as a connectable network on Settings → Integrations. Consider `off` in production until a Short has been published end to end.
   - `PUBLISHING_MEDIA_URL` or `BETTER_AUTH_URL` must be reachable from the internet, as for images.
2. **Database**: apply `0056_post_videos` (the `post_videos` table), `0057_ai_usage_draft` (per-post cost) and `0065_post_videos_recorder_only` (drops the AI-clip columns) **before deploying this code**: without `0065`, starting a video fails on the old `estimated_cost_usd` column. The build does not migrate. All three migrations are idempotent.
   ```bash
   npm run db:migrate
   ```
3. **The worker**: with a long-running server, nothing more. On Vercel, timers don't run and the Hobby cron in `vercel.json` fires once a day. So a video nobody watches is stored only when someone opens its post, or on the next `/api/cron/jobs` call. Point an external pinger at it every few minutes, as [PUBLISHING.md](PUBLISHING.md#4-the-worker) suggests.

## Operating it

- **Videos running or stuck**:
  ```sql
  SELECT id, draft_id, status, model_id, created_at, last_checked_at, error
  FROM post_videos WHERE status = 'generating' ORDER BY created_at;
  ```
- **Recent failures**: `SELECT id, draft_id, error, completed_at FROM post_videos WHERE status = 'failed' ORDER BY completed_at DESC LIMIT 20;`
- **Spend on video looks**: `SELECT date_trunc('day', created_at) AS day, count(*), sum(cost_usd) FROM ai_usage WHERE stage = 'video_look' GROUP BY 1 ORDER BY 1 DESC;`
- To give up a video stuck in `generating`, set it to `failed`; the reviewer can then record it again.
- The media route logs each HEAD and GET Buffer makes (`Video <id>: HEAD from …`), which shows whether Buffer reached it.

## Tests

| Test | Needs | Covers |
| --- | --- | --- |
| `tests/video.test.ts` | nothing | the video spec, video formats never created another way, the script asking for slides, the recorder's plan (cards, slides, captions, timing, stored plan read back) and page (contrast, no markup from text, embedded fonts), the look (Brand Theme first, nearest platform, readable colours, pace), the formats (a page of its own each, cards or cuts, framed photos, readable alternating colours, highlighted words, recent posts shown to the skill as data), the scene pictures (which scenes, picture briefs in the plan, blurred backdrops never next to their picture, transitions, white words and brand-coloured key words over pictures, no numbers, the video wording for the image model, wrong pictures left out), which ideas draft a video, no generated image on a video post |
| `tests/multi-platform.test.ts` → "short videos" | nothing | the script schema, the caption that goes out with the video, the Short's title rule, no URLs in a caption |
| `tests/publishing-units.test.ts` | nothing | video media tokens and links, each network's video metadata |
| `tests/publishing.test.ts` → M3, M3b | `DATABASE_URL` | a Reel without its video is refused (an image is no stand-in); a Reel with its video goes out as a Reel with the video from its link |

Buffer can't run in CI. A recording runs locally with `pnpm video:sample` and is checked with `pnpm video:check` (no database, no cost).

## Troubleshooting

- **"Videos are kept in object storage; set STORAGE_BUCKET to make them."**: no bucket is configured.
- **"Buffer cannot download this post's images or video from …, which only this computer can reach"**: set `PUBLISHING_MEDIA_URL` to a public address (locally, a tunnel).
- **"Video could not be read from its URL"** from Buffer: check that `HEAD` on the `/api/publishing-media/video/….mp4` link answers 200 with `Content-Length`, and look for the route's log lines. Nothing was posted, so **Try again** is safe.
- **"The video could not be recorded: No browser was found…"** or **"…ffmpeg was not found…"**: locally, install a browser or set `CHROMIUM_PATH`/`FFMPEG_PATH`; on Vercel, check that the build included `node_modules/@sparticuz/chromium/bin` and `node_modules/ffmpeg-static/ffmpeg` for the route (see the recorder's README).
- **A recording stays "Recording" on Vercel**: it was started outside the recording routes and is waiting for one; open the post, or call `/api/cron/jobs`.
- **A video stays "Recording" for a long time**: check the row's `last_checked_at`. If it is not moving, nothing is recording it: no page is open and the worker or cron is not running.
- **"…column "estimated_cost_usd" … violates not-null constraint"** when starting a video: migration `0065` has not been applied to this database.
