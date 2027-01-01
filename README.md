# Arji

**Show the form. Say the answers. Arji writes them in.**

Outside many public offices in India sits an *arji-navis*, a letter-writer. People who cannot read the form tell them their
answers, and the letter-writer fills it in. Arji does that job on a phone.

1. Photograph a paper form, or open a PDF.
2. Arji finds every blank and asks for it aloud, one question at a time, in your language.
3. Answer by speaking. One sentence can fill several blanks: "I'm Ramesh Patel from Patan, born 5 May 1980".
4. Get the same form back, filled in, as a PDF to print and sign.

You can speak Gujarati, Hindi, English, Marathi, Bengali, Tamil, Telugu, Urdu, Spanish, Portuguese, Arabic, Swahili or
Vietnamese. The answers are written in the language the form is printed in.

## What makes it safe to use

- **Secret numbers stay on the phone.** Identity, bank and card numbers sit in locked boxes. They are typed by hand, have no
  microphone, and are left out of every request. [`public/lib/privacy.js`](public/lib/privacy.js) builds those requests, the
  server strips locked boxes a second time, and [a test](test/page.test.js) fills a whole form and searches all traffic for
  the number.
- **Numbers already on the paper can be covered** with a finger before the page is sent. The ink goes into the pixels of the
  copy that is sent. The finished form keeps the original.
- **Arji never signs.** Signatures, thumb prints, photographs and declarations are left for the person, and each declaration is
  explained first in their language.
- **Code checks what Gemini writes.** Dates must exist, choices must be on the form, and numbers must fit their boxes.
  Anything else is asked again.
- **Nothing is kept.** There is no database and no account. Interactions are sent with `store: false`.

What does leave the phone: the photo of the form and what is said, which go to the Gemini API. On Gemini's free tier, Google
may use them to improve its products. The app says so on its first screen.

## How it is built

```
Phone                                          Server                       Gemini
─────                                          ──────                       ──────
photo or PDF, cover numbers  ── /api/read ───▶ read.js    ── picture ─────▶ gemini-helium
blanks light up one by one   ◀── JSON lines ── checks each ◀─ JSON stream ── finds blanks, writes questions
question is heard            ── /api/speak ──▶ speak.js   ── sentence ────▶ gemini-3.8-flash-tts
spoken answer                ── /api/answer ─▶ answer.js  ── sound ───────▶ gemini-3.5-flash-lite
ink appears on the form      ◀── values ────── fields.js  ◀─ JSON ───────── hears, translates, fills several blanks
locked numbers, drawing, PDF: on the phone only
```

- **Reading.** One Interactions API call turns the picture into a list of blanks: where to write, what kind of answer fits,
  whether it is secret, and how to ask for it aloud. The answer is streamed, and each blank is shown as soon as its JSON is
  complete.
- **Answering.** Gemini gets the sound itself, not a transcript, together with the blanks. It decides which ones the words
  answer, and whether the person was asking something or wants to skip.
- **Speaking.** The server signs every sentence it writes and reads out only signed ones, so the speech endpoint cannot be used
  for anything else.
- **Falling back.** Each job has an order of models. When one is out of quota, the next one answers. When Gemini's voice is used
  up, the phone's own voice takes over.
- **Drawing.** The answers are drawn on the original picture and moved onto the nearest ruled line. The PDF is made on the
  phone.

There is no framework and no build step. The server uses one package, the official `@google/genai` SDK.

## Run it

You need Node 22 or newer and a key from [Google AI Studio](https://aistudio.google.com/apikey).

```sh
npm install
export GEMINI_API_KEY=your-key
npm start          # http://localhost:3000
npm test           # no key needed, Gemini is replaced at the network
npm run typecheck
```

To put it online, import this repository in Vercel and add `GEMINI_API_KEY` as an environment variable. `npm start` also runs in
any container and listens on `PORT`. The key is read on the server and is never sent to the page.

## Measure it

Open `/bench` on a running copy. It reads the sample forms and runs a set of answers in six languages against live Gemini, then
counts what was right. The forms are drawn by [`bench/make_forms.py`](bench/make_forms.py), which also records the exact place
of every blank. The set includes questions, corrections, impossible dates and someone trying to give the app orders.

## Limits

- Handwriting already on a form is left alone, not read.
- A badly folded or very dark photo moves the boxes. Every answer can be changed by tapping it.
- Arji explains what a form says. It does not give legal advice, and it cannot say whether someone qualifies.
- People should not say an identity or bank number aloud: sound goes to Gemini.

## Made with

Gemini API through `@google/genai`; [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) to open PDFs; the
[Anek](https://github.com/EkType/Anek), Noto Sans Arabic and [Courier Prime](https://quoteunquoteapps.com/courierprime/) typefaces (OFL). The sample
bank, office and clinic are invented. The code was written with the help of an AI coding assistant.

MIT licence.
