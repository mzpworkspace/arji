"""Draws the sample forms and writes down where every blank is, so that Arji's reading can be measured against the truth.

Every office and bank on them is invented. Run: python3 bench/make_forms.py  (needs weasyprint and pypdfium2)
"""
import html, json, pathlib
import numpy as np
import pypdfium2
from PIL import Image, ImageFilter
from weasyprint import HTML

ROOT = pathlib.Path(__file__).resolve().parent.parent
FONTS = (ROOT / 'public/fonts').as_uri()
W, H = 210, 297  # A4 in mm


class Form:
    def __init__(self, title, sub, note, accent):
        self.parts, self.fields, self.y = [], [], 46
        self.text(15, 12, title, 17, 700, accent)
        self.text(15, 21, sub, 10.5, 400)
        self.text(15, 27, note, 8, 400, '#555')
        self.parts.append(f'<hr style="left:15mm;top:36mm;width:180mm;border-top:.6mm solid {accent}">')

    def text(self, x, y, words, size=10, weight=400, color='#111', width=None):
        w = f'width:{width}mm;' if width else 'white-space:nowrap;'
        self.parts.append(f'<p style="left:{x}mm;top:{y}mm;font-size:{size}pt;font-weight:{weight};color:{color};{w}">{html.escape(words)}</p>')

    def rect(self, x, y, w, h, style='border:.25mm solid #222'):
        self.parts.append(f'<div style="left:{x}mm;top:{y}mm;width:{w}mm;height:{h}mm;{style}"></div>')

    def note(self, label, kind, x, y, w, h, private=False, cells=0, options=()):
        box = lambda a, b, c, d: [round(b / H * 1000), round(a / W * 1000), round((b + d) / H * 1000), round((a + c) / W * 1000)]
        self.fields.append({'label': label, 'kind': kind, 'box': box(x, y, w, h), 'private': private, 'cells': cells,
                            'options': [{'label': o, 'box': box(*b)} for o, b in options]})

    def line(self, label, x=15, width=180, at=45, kind='text', private=False, step=11):
        self.text(x, self.y, label)
        self.rect(x + at, self.y + 5.6, width - at, 0, 'border-top:.25mm solid #222')
        self.note(label, kind, x + at, self.y - 1.5, width - at, 7, private)
        self.y += step

    def cells(self, label, n, at=45, size=6.4, kind='text', private=False, step=12):
        self.text(15, self.y + .6, label)
        for i in range(n):
            self.rect(15 + at + i * size, self.y - 1, size, 7)
        self.note(label, kind, 15 + at, self.y - 1, n * size, 7, private, n)
        self.y += step

    def choice(self, label, options, at=45, gap=30, step=11):
        self.text(15, self.y, label)
        found = []
        for i, o in enumerate(options):
            x = 15 + at + i * gap
            self.rect(x, self.y + .2, 4, 4)
            self.text(x + 5.6, self.y, o)
            found.append((o, (x, self.y + .2, 4, 4)))
        self.note(label, 'choice', 15 + at, self.y - .5, gap * len(options), 5.4, options=found)
        self.y += step

    def heading(self, words):
        self.rect(15, self.y - 1, 180, 7, 'background:#e6e6e6')
        self.text(17, self.y, words, 10, 700)
        self.y += 11

    def area(self, label, kind, x, y, w, h, style='border:.25mm solid #222'):
        self.rect(x, y, w, h, style)
        self.text(x + 1, y + h - 5 if kind != 'photo' else y + h / 2 - 3, label, 8, 400, '#555', w - 2)
        self.note(label, kind, x, y, w, h)

    def save(self, name, photo):
        css = f'''@font-face{{font-family:Latin;src:url({FONTS}/anek-latin.woff2)}}
        @font-face{{font-family:Deva;src:url({FONTS}/anek-devanagari.woff2)}}
        @page{{size:A4;margin:0}} body{{margin:0;font-family:Latin,Deva}} p,div,hr{{position:absolute;margin:0;border:0;box-sizing:border-box;line-height:1.3}}'''
        pdf = HTML(string=f'<style>{css}</style>{"".join(self.parts)}').write_pdf()
        page = pypdfium2.PdfDocument(pdf)[0].render(scale=170 / 72).to_pil().convert('RGB')
        if photo:  # uneven light, slight blur and grain, as from a phone; nothing moves, so the boxes stay true
            a = np.asarray(page.filter(ImageFilter.GaussianBlur(.7)), dtype=np.float32)
            h, w = a.shape[:2]
            light = .80 + .2 * (np.linspace(0, 1, w)[None, :] * .6 + np.linspace(1, .4, h)[:, None] * .5)
            a = a * np.minimum(light, 1)[..., None] * np.array([1, .985, .94]) + np.random.default_rng(7).normal(0, 4, a.shape)
            page = Image.fromarray(a.clip(0, 255).astype('uint8'))
        page.save(ROOT / f'public/forms/{name}.jpg', quality=86)
        page.crop((0, 0, page.width, int(page.width * 1.15))).resize((320, 368)).save(ROOT / f'public/forms/{name}-small.jpg', quality=80)
        return {'form': name, 'fields': self.fields}


def bank():
    f = Form('SUVARNA GRAM CO-OPERATIVE BANK', 'Savings Account Opening Form', 'Sample form for Arji. This bank does not exist. Fill in BLOCK LETTERS.', '#7a1f2b')
    f.area('Paste recent photograph', 'photo', 163, 40, 32, 38)
    f.cells('Full name', 18, size=5.6); f.line("Father's / husband's name", width=142, at=48); f.cells('Date of birth', 8, kind='date')
    f.choice('Gender', ['Male', 'Female', 'Other'])
    f.choice('Marital status', ['Married', 'Unmarried', 'Widowed'])
    f.line('Occupation'); f.line('Residential address'); f.line('Village / town', width=88, step=0); f.line('District', x=110, width=85, at=20)
    f.cells('PIN code', 6, kind='number'); f.cells('Mobile number', 10, kind='number')
    f.cells('Aadhaar number', 12, kind='number', private=True); f.cells('PAN', 10, private=True)
    f.heading('Nominee')
    f.line('Name of nominee'); f.line('Relationship', width=88, step=0); f.line('Age', x=110, width=85, at=20, kind='number')
    f.choice('Services needed', ['Passbook', 'ATM card', 'SMS alerts'], gap=34)
    f.text(15, f.y, 'I declare that the information given above is true. I understand that the bank may close the account if any of it is found to be false. Attach a copy of proof of address and two photographs.', 9, width=180)
    f.note('I declare that the information given above is true', 'declaration', 15, f.y, 180, 9)
    f.area('Signature or thumb impression of applicant', 'signature', 15, 259, 80, 24)
    f.area('For bank use only: account number and officer', 'office', 115, 259, 80, 24, 'border:.25mm solid #222;background:#eee')
    return f.save('bank', True)


def pension():
    f = Form('तालुका समाज कल्याण कार्यालय', 'वृद्धावस्था पेंशन के लिए आवेदन पत्र', 'अर्ज़ी ऐप का नमूना फ़ॉर्म। यह असली सरकारी फ़ॉर्म नहीं है।', '#1f4d3a')
    f.area('फोटो चिपकाएँ', 'photo', 163, 40, 32, 38)
    f.line('आवेदक का नाम', width=142); f.line('पिता / पति का नाम', width=142); f.line('जन्म तिथि', width=142, kind='date')
    f.choice('लिंग', ['पुरुष', 'महिला', 'अन्य'])
    f.line('गाँव', width=88, step=0); f.line('तहसील', x=110, width=85, at=20); f.line('ज़िला', width=88, step=0); f.line('राज्य', x=110, width=85, at=20)
    f.line('मोबाइल नंबर', kind='number'); f.line('परिवार की सालाना आय (रुपये)', at=62, kind='number')
    f.choice('क्या आप बी.पी.एल. सूची में हैं?', ['हाँ', 'नहीं'], at=62)
    f.choice('क्या कोई और पेंशन मिलती है?', ['हाँ', 'नहीं'], at=62)
    f.heading('बैंक का विवरण')
    f.line('बैंक का नाम'); f.line('शाखा'); f.line('खाता संख्या', kind='number', private=True); f.line('आधार संख्या', kind='number', private=True)
    f.text(15, f.y, 'मैं घोषणा करता/करती हूँ कि ऊपर दी गई जानकारी सही है। जानकारी गलत पाए जाने पर पेंशन बंद की जा सकती है और दी गई राशि वापस ली जा सकती है। आयु प्रमाण पत्र और आय प्रमाण पत्र की प्रति साथ लगाएँ।', 9, width=180)
    f.note('मैं घोषणा करता/करती हूँ कि ऊपर दी गई जानकारी सही है', 'declaration', 15, f.y, 180, 10)
    f.area('आवेदक के हस्ताक्षर / अंगूठे का निशान', 'signature', 115, 252, 80, 26)
    return f.save('pension', True)


def clinic():
    f = Form('NEEM TREE CLINIC', 'New Patient Registration', 'Sample form for Arji. This clinic does not exist.', '#1d3f72')
    f.line('Patient name'); f.line('Date of birth', width=88, step=0, kind='date'); f.line('Age', x=110, width=85, at=20, kind='number')
    f.choice('Sex', ['Male', 'Female', 'Other']); f.line('Address'); f.line('City', width=88, step=0); f.line('Postcode', x=110, width=85, at=22, kind='number')
    f.line('Phone', kind='number'); f.line('Language you speak')
    f.heading('In an emergency, call')
    f.line('Name'); f.line('Relation to patient', width=88, step=0); f.line('Phone', x=110, width=85, at=20, kind='number')
    f.heading('About this visit')
    f.choice('First visit here?', ['Yes', 'No']); f.choice('Do you need an interpreter?', ['Yes', 'No'], at=52); f.line('Reason for visit')
    f.line('National ID number', kind='number', private=True)
    f.area('Signature', 'signature', 15, 240, 80, 22)
    f.area('Reception use only', 'office', 115, 240, 80, 22, 'border:.25mm solid #222;background:#eee')
    return f.save('clinic', False)


if __name__ == '__main__':
    (ROOT / 'public/forms').mkdir(exist_ok=True)
    (ROOT / 'public/bench-data').mkdir(exist_ok=True)
    (ROOT / 'public/bench-data/truth.json').write_text(json.dumps([bank(), pension(), clinic()], ensure_ascii=False, indent=1))
    icon = (ROOT / 'public/icon.svg').read_text()
    for size in (192, 512):
        pdf = HTML(string=f'<style>@page{{size:{size}px;margin:0}}body{{margin:0}}svg{{display:block;width:{size}px;height:{size}px}}</style>{icon}').write_pdf()
        pypdfium2.PdfDocument(pdf)[0].render(scale=96 / 72, fill_color=(0, 0, 0, 0)).to_pil().resize((size, size)).save(ROOT / f'public/icon-{size}.png')
