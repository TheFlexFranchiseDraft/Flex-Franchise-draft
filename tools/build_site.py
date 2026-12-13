"""Combine src/template.html + src/*.js + data/personnel.json into index.html (the whole website)."""
import os, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = lambda *p: os.path.join(ROOT, *p)


def build():
    data = open(S('data', 'personnel.json'), encoding='utf-8').read().replace('<', '\\u003c')
    parts = {k: open(S('src', f), encoding='utf-8').read() for k, f in
             [('__ENGINE__', 'engine.js'), ('__BACKEND__', 'backend.js'), ('__APP__', 'app.js')]}
    for k, v in parts.items():
        if '</script' in v.lower():
            sys.exit(f'{k} contains a closing script tag')
    html = open(S('src', 'template.html'), encoding='utf-8').read().replace('__DATA__', data)
    for k, v in parts.items():
        html = html.replace(k, v)
    open(S('index.html'), 'w', encoding='utf-8').write(html)
    print('index.html', len(html), 'bytes')


if __name__ == '__main__':
    build()
