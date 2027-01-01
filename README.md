# Arji

**Show the form. Say the answers. Arji writes them in.**

Try it: <https://arji.vercel.app>

Outside many public offices in India sits an *arji-navis*, a letter-writer. People who cannot read the form tell them their
answers, and the letter-writer fills it in. Arji does that job on a phone.

1. Photograph a paper form, crooked and in bad light if need be, or open a PDF. Arji lays the page flat.
2. Arji finds every blank and asks for it aloud, one question at a time, in your language.
3. Talk. One sentence can fill several blanks: "I'm Ramesh Patel from Patan, born 5 May 1980". The microphone closes when you
   stop speaking and opens again after the next question, so a whole form can be filled with one tap.
4. A pen writes each answer on your own form. Arji then checks it the way an office clerk would, reads it back to you, and
   gives you the same form as a PDF to print and sign.

It works in Gujarati, Hindi, English, Marathi, Bengali, Tamil, Telugu, Urdu, Spanish, Portuguese, Arabic, Swahili and
Vietnamese. Someone who cannot read that list taps the microphone and says anything; Arji hears which language it is. The
answers are written in the language the form is printed in.

## What makes it safe to use

- **Secret numbers stay on the phone.** Identity, bank and card numbers sit in locked boxes. They are typed by hand, have no
  microphone, and are left out of every request. [`public/lib/privacy.js`](public/lib/privacy.js) builds those requests, the
  server strips locked boxes a second time, and [a test](test/page.test.js) fills a whole form and searches all traffic for
  the number.
- **Numbers already on the paper can be covered** with a finger before the page is sent. The ink goes into the pixels of the
  copy that is sent. The finished form keeps the original.
- **Arji never signs.** Signatures, thumb prints, photographs and declarations are left for the person, and each declaration is
  explained first in their language.
- **Code checks what Gemini writes.** Dates must exist, choices must be on the form, and phone numbers must be complete.
  Anything else is asked again, and Arji does not claim to have written it.
- **Nothing is kept.** There is no database and no account. Interactions are sent with `store: false`.

What does leave the phone: the photo of the form and what is said, which go to the Gemini API. On Gemini's free tier, Google
may use them to improve its products. The app says so on its first screen.

## How it is built

```
Phone                                             Server                          Gemini
─────                                             ──────                          ──────
"say anything"                 ── /api/hello ───▶ hello.js   ── sound ──────────▶ gemini-3.5-flash-lite
photo: find page, flatten, light  (page.js)
cover numbers                  ── /api/read ────▶ read.js   ─┬─ picture ────────▶ gemini-3.5-flash-lite
first question at once         ◀── JSON lines ───            │◀── JSON stream ─── names the blanks, writes questions
                                                             └─ picture ────────▶ gemini-3.6-flash
places light up, pen starts    ◀── JSON lines ─── checks each ◀── JSON stream ─── points exactly to every blank
question is heard              ── /api/speak ───▶ speak.js   ── sentence ───────▶ gemini-3.8-live
spoken answer                  ── /api/answer ──▶ answer.js  ── sound ──────────▶ gemini-3.5-flash-lite
a pen writes on the form       ◀── values ─────── fields.js  ◀── JSON ─────────── hears, translates, fills several blanks
doubts and a reading aloud     ◀── /api/review ── review.js  ◀── JSON ─────────── looks for what does not add up
locked numbers, drawing, PDF: on the phone only
```

- **Laying the page flat.** [`public/lib/page.js`](public/lib/page.js) finds the sheet of paper in a photo, follows its edges
  past folds and shadows, undoes the perspective and evens out the light. It is plain JavaScript and runs on the phone. When
  the edges are not clear the photo is used as it is, and the corners can be dragged by hand.
- **Reading, twice at once.** In our tests the quick Lite model named every blank within seconds but pointed to the wrong places,
  and the stronger models pointed well but thought for a long time first. So both read the page. The first question comes from
  the quick look, and the conversation starts. When the exact places arrive, [`align.js`](public/lib/align.js) joins the two
  lists, and the pen writes down what was said in the meantime. Ruled lines and letter boxes are then measured in the picture
  itself ([`draw.js`](public/lib/draw.js)). When several places miss the printed lines, Gemini 4 Hydrogen, the slowest and the
  most exact in our tests, measures the page again.
- **Answering.** Gemini gets the sound itself, not a transcript, together with the blanks. It decides which ones the words
  answer, and whether the person was asking something or wants to skip.
- **Checking.** When the questions are done, Gemini looks for what an office would send back: an age that does not go with a
  date of birth, an answer in the wrong place. It raises a question; the person decides.
- **Staying up.** Each job has an order of models ([`server/gemini.js`](server/gemini.js)). When one fails the next is asked.
  When one is silent for too long the next is asked as well, and the first to answer wins. When a stream breaks in the middle
  of a page, another model reads it and only the missing blanks are added. When Gemini's voice is slow or used up, the
  phone's own voice speaks. When nothing answers, typed words can still go on the form.
- **Sparing the quota.** A sample form is the same for everybody, so the network in front of the server may keep its reading and
  its questions for a day. A form of your own is never kept.
- **Speaking.** Gemini's live model reads each sentence aloud. Its own transcript is compared with the sentence, because someone
  who cannot read has to hear the right words. The speech models and the phone's voice stand in for it. The
  server signs every sentence it writes and reads out only signed ones, so the speech endpoint cannot be used for anything
  else.
- **Drawing.** The answers are drawn on the page and moved onto the nearest ruled line. The PDF is made on the phone.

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

Open `/bench` on a running copy. It runs against live Gemini and counts what was right:

- three sample forms, flat and as phone photos, with the exact place of every blank known
- twenty answers in six languages, with questions, corrections, impossible dates and someone trying to give the app orders
- five finished forms, three of them with a mistake
- a sentence spoken by Gemini and heard again

[`bench/make_forms.py`](bench/make_forms.py) draws the forms and [`bench/make_photos.py`](bench/make_photos.py) puts them on a
table, folded and in a shadow. `/bench?model=gemini-3.5-flash-lite` reads the forms with one model alone.

## Limits

- Handwriting already on a form is left alone, not read.
- White paper on a white table has no edge to find. Then the corners have to be dragged by hand.
- The app's own words in the thirteen languages were written by an AI and have not all been checked by native speakers.
- Arji explains what a form says. It does not give legal advice, and it cannot say whether someone qualifies.
- People should not say an identity or bank number aloud: sound goes to Gemini.

## Made with

Gemini API through `@google/genai`; [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) to open PDFs; the
[Anek](https://github.com/EkType/Anek), [Noto Sans Arabic](https://github.com/notofonts/arabic) and
[Courier Prime](https://quoteunquoteapps.com/courierprime/) typefaces (OFL). The sample bank, office and clinic are invented.
The code was written with the help of an AI coding assistant.

MIT licence.
