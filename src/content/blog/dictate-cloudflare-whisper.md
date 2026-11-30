---
title: "Handy Was Great. My Laptop Wasn't. So I Built My Own Dictation Tool."
date: 2026-12-01
description: "How a 2013 laptop, a noisy microphone and Cloudflare's free Whisper turned a local dictation setup into a small tool of my own, built together with Claude Opus 5.5."
tags: [linux, ai, dictation, cloudflare]
draft: true
---

I dictate almost everything now: blog posts, messages, long prompts for Claude. On my Mac that's Wispr Flow. On my old Lenovo Y500, a 2013 laptop running Ubuntu, it was [Handy](https://github.com/cjpais/Handy).

Handy deserves a proper shout-out first. It's a free, open-source dictation app by [CJ Pais](https://github.com/cjpais): press a shortcut, speak, and the text appears wherever your cursor is. It runs speech models **on your own machine**, it's well made, and it's moving fast. If you have a reasonably modern computer, go and use it.

My computer is not reasonably modern. This is the story of what went wrong, what I learned about my own microphone, and how I ended up with a small tool of my own, built together with Claude Opus 5.5 in an afternoon.

## Problem one: waiting

Handy's default model on my laptop was Whisper Base. It only starts transcribing **after** you stop talking, and my CPU (an i7 from 2012, without the AVX2 instructions newer models lean on) is slow. A 39-second dictation took **36 seconds** to come out. Talk for a few minutes and you could make tea while it caught up.

Handy also supports **streaming** models, which transcribe while you talk. We switched to NVIDIA's Nemotron (0.6B parameters, English), and the wait disappeared: an 85-second dictation was ready about a second after I stopped.

Then I started noticing that long dictations came out **half-empty**.

## Problem two: missing sentences

One 31-second dictation produced 41 words. Normal speech is about 2.5 words a second, so roughly half was gone. Some of what did arrive was wrong: "mutual fund" became "Nutual Fitzer".

So I read the same paragraph aloud a few times and we scored the output word by word. Nemotron got **45–71% of the words wrong**, and on the worst run it skipped two whole paragraphs.

Before blaming the model, Claude measured the recordings themselves, and that's where the real culprit showed up.

## The microphone was the problem

- The mic input was set to **35%**. My speech was recording at about −45 dB, when normal is around −20 to −30.
- Raising the level didn't help, because the laptop's **fan rumble** got louder too. My voice was only **7–10 dB** above the background noise. A clean recording has 30 dB or more.
- PipeWire, Linux's audio system, has **WebRTC noise suppression** built in. We added it as a virtual "noise-suppressed mic" and made it the default. That doubled the gap to about 19 dB, and errors dropped from 53% to 45%.

Better, but 45% is still unusable. A small local model can only do so much with poor audio, and my laptop can't run a big one.

## The cloud, for free

Cloudflare's **Workers AI** runs models on their GPUs, and the free plan gives you **10,000 "neurons" a day**. One of the models is **Whisper Large v3 Turbo**, the big Whisper, at about 47 neurons per minute of audio. That's roughly **210 minutes of transcription a day, free**.

Same 39-second recording, same noisy mic:

| | Words captured (of ~130) | Word error rate |
|---|---|---|
| Nemotron 0.6B, on my laptop | 39 | 71% |
| Whisper Large v3 Turbo, Cloudflare | 131 | 35% |

It caught every sentence and halved the errors. That test was me reading carefully, which is oddly harder than talking. In normal dictation it's been close to word-perfect, even on this mic.

## Why not just add Cloudflare to Handy?

Handy's maintainer keeps it **local-only on purpose**, and that's a fair design choice. Recent Handy versions do have a "transcription hook" that can swap the text before it's pasted. But Handy would still run its local model on every dictation first, and on my CPU that's the expensive part we'd be throwing away.

So we looked at what Handy was actually doing on my setup:

- **The shortcut:** on GNOME with Wayland, the desktop already handled it and just told Handy to start or stop.
- **Recording:** PipeWire can do that with one command.
- **Pasting:** a clipboard copy plus a Shift+Insert keypress through `ydotool`.
- **The model:** the part we wanted to replace anyway.

Everything except the model was already done by tools on the system. So instead of forking an app, we wrote one Python file.

## dictate

[dictate](https://github.com/Alafazam/dictate) is a single Python file plus an install script. It uses only the standard library, apart from GTK for the bubble:

1. **Ctrl+Space** starts recording from the noise-suppressed mic.
2. **Ctrl+Space** again stops. The audio is squeezed into a small MP3 (5× smaller than WAV, same transcript) and sent to Whisper on Cloudflare.
3. The text is pasted where your cursor is, and whatever was on your clipboard before is put back.
4. **If the cloud fails** (offline, an error, a timeout), the same audio goes through Handy's local model instead, using Handy's command-line mode. Handy is still installed, it just doesn't run in the background any more.

Over my first ten real dictations, the median wait after I stopped talking was **3 seconds**, and the longest was 6.

There's one more piece, and it took a couple of tries: knowing that it's actually recording. I keep GNOME's top bar hidden, so the system's microphone icon was invisible. GNOME on Wayland also doesn't let apps place their own floating windows, which is why Handy's popup used to land in odd places and disappear behind other windows. The trick that worked was running a tiny bubble through **XWayland** (the X11 compatibility layer) as a popup window: it sits at the bottom centre, stays on top, and never takes keyboard focus, so the paste can't land in it.

<figure class="shot">
<img src="/images/blog/dictate/bubble.webp" alt="Two small dark pills: one with a red dot, a level meter and a 0:07 timer; one with a red dot and the word Transcribing" width="420" height="212" />
<figcaption>Recording, with a level meter that moves with your voice, then "Transcribing…" until the text lands.</figcaption>
</figure>

A few extras grew out of daily use: `dictate position top-right` moves the bubble, `dictate last 5` shows recent transcripts, and `dictate local on` keeps everything on the laptop when I don't want audio leaving it.

One honest limitation: I often mix Hindi and English, and Whisper doesn't handle that. It picks one language and translates the rest. dictate has a switch for other speech services for those moments, but that's a story for another post.

## Set it up yourself

You need a Linux desktop with GNOME on Wayland, PipeWire, `ffmpeg`, `wl-clipboard`, and `ydotool` with its daemon running.

**1. Create a free Cloudflare account** at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). Email and password, no card needed for Workers AI's free allocation.

**2. Create an API token** that can only run AI models. Go to **My Profile → API Tokens → Create token**, give it a name, and pick the **Workers AI** template.

<figure class="shot">
<img src="/images/blog/dictate/cloudflare-create-token.webp" alt="Cloudflare's Create token page with the name dictate and a list of policy templates, Workers AI at the bottom" width="540" height="520" />
<figcaption>Name the token, then choose the Workers AI template at the bottom of the list.</figcaption>
</figure>

<figure class="shot">
<img src="/images/blog/dictate/cloudflare-workers-ai-template.webp" alt="The token form with an account policy granting Workers AI Read and Workers AI Write" width="540" height="500" />
<figcaption>The template grants two permissions: Workers AI Read and Write. Nothing else on your account.</figcaption>
</figure>

Click **Continue to summary**, check it, then **Create Token**. Cloudflare shows the token **once**, so copy it straight away.

<figure class="shot">
<img src="/images/blog/dictate/cloudflare-token-summary.webp" alt="Token summary: name dictate, no expiration, Workers AI Read and Edit on all accounts" width="540" height="480" />
<figcaption>The summary before creating it.</figcaption>
</figure>

**3. Find your account ID.** It's the long string in the dashboard's address bar: `dash.cloudflare.com/<account-id>/home`.

**4. Save both** in your shell config. These commands wait for you to paste, so the values never end up in your shell history:

```bash
read "t?Paste Cloudflare API token: " && echo "export CLOUDFLARE_AI_TOKEN=$t" >> ~/.zshrc && source ~/.zshrc && echo "Saved"
```

```bash
read "a?Paste Cloudflare account ID: " && echo "export CLOUDFLARE_ACCOUNT_ID=$a" >> ~/.zshrc && source ~/.zshrc && echo "Saved"
```

(dictate also reads them straight from those lines, because GNOME shortcuts don't start through your shell.)

**5. Install dictate:**

```bash
git clone https://github.com/Alafazam/dictate.git ~/dictate && ~/dictate/install.sh
```

The installer links `dictate` into `~/.local/bin` and binds **Ctrl+Space**. Use `DICTATE_HOTKEY='<Super><Alt>d'` for another key. If you have Handy installed, it also turns off Handy's background autostart and keeps it as the offline fallback.

Then press Ctrl+Space and talk.

**6. Optional, if your mic picks up fan noise:** the repo has the PipeWire noise-suppression config I use, in `extras/`. Copy it into `~/.config/pipewire/pipewire.conf.d/`, restart PipeWire, and pick "Mic (noise suppressed)" as your input in GNOME's sound settings.

## What I'd tell my past self

- **Check the audio before blaming the model.** I spent days comparing models when the biggest problem was a mic at 35% next to a loud fan.
- **Old hardware plus free cloud tiers is a real combination.** My laptop records, compresses and pastes; a GPU somewhere else does the hard part, for free.
- **You can stand on a tool's shoulders without forking it.** Handy showed what good dictation feels like, and its command-line mode is still my offline fallback.

Next up is a ₹399 clip-on USB mic. I'll rerun the same reading test when it arrives.
