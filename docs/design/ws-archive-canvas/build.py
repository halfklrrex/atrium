#!/usr/bin/env python3
"""Build the Atrium archive-workspaces design canvas into dist/index.html (one self-contained page).
Usage: python3 build.py   (from this folder). No network, no dependencies."""
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def read(name):
    with open(os.path.join(HERE, name), encoding='utf-8') as f:
        return f.read()


NAV = [('prototype', 'Prototype'), ('menus', 'Menu and dialogs'), ('archived', 'Archived'), ('dark', 'Dark'), ('devices', 'Phone and tablet')]
HAND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>'
SEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 7.5-6.2 1.9L10.5 19z"/></svg>'

body = (
    '<div class="tb" role="toolbar" aria-label="Canvas controls"><span class="tb-brand">Atrium &middot; archive workspaces</span>'
    '<nav class="tb-nav" aria-label="Sections">' + ''.join('<a href="#%s">%s</a>' % n for n in NAV) + '</nav>'
    '<span class="lab">Artboards</span><div class="segc" id="tbTheme" role="group" aria-label="Artboard theme">'
    '<button type="button" class="on" data-v="as">As designed</button><button type="button" data-v="light">Light</button><button type="button" data-v="dark">Dark</button></div></div>'
    '<div class="zb" role="toolbar" aria-label="Canvas navigation">'
    '<button type="button" id="zbHand" class="on" aria-pressed="true" title="Hand tool: drag to move around (H)">' + HAND + 'Hand <kbd>H</kbd></button>'
    '<button type="button" id="zbSel" aria-pressed="false" title="Select tool: use the artboards (V)">' + SEL + 'Interact <kbd>V</kbd></button>'
    '<span class="sep"></span>'
    '<button type="button" id="zbOut" aria-label="Zoom out" title="Zoom out (-)">&minus;</button><output id="zbPct" aria-live="off">100%</output>'
    '<button type="button" id="zbIn" aria-label="Zoom in" title="Zoom in (+)">+</button>'
    '<span class="sep"></span>'
    '<button type="button" id="zbFit" title="Fit the canvas width (1)">Fit</button>'
    '<button type="button" id="zb100" title="Actual size (0)">100%</button></div>'
    '<div class="zb-hint" id="zbHint">Drag to move around &middot; pinch or Cmd/Ctrl + scroll to zoom &middot; press V to click the prototype</div>'
    '<div id="viewport"><div id="world"><main class="canvas">'
    '<header class="cover"><h1>Archive workspaces</h1><p>Archive a workspace to put it away, restore it any time, and reach delete from the same menu. '
    'Screens for the menu, the archive confirm, the Archived section, the read-only banner, dark theme, phone and tablet. All names are fictional.</p></header>'
    '<div id="canvasBody"></div></main></div></div>'
)

html = ('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>Atrium: archive workspaces (design canvas)</title>'
        '<meta name="claude:search" content="Interactive design canvas for archiving workspaces in a work-management app. Pan and zoom with a hand tool, zoom buttons and fit, jump between sections, switch every screen between light and dark, and click through a working prototype of the workspace menu, archive confirm, Archived section and restore. Looks like a design board with desktop, tablet and phone screens.">'
        '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600&family=Poppins:wght@300;600;700&display=swap">'
        '<style>' + read('canvas.css') + '</style></head><body>' + body +
        '<script>' + read('screens.js') + '</script><script>' + read('pan.js') + '</script></body></html>')

os.makedirs(os.path.join(HERE, 'dist'), exist_ok=True)
out = os.path.join(HERE, 'dist', 'index.html')
with open(out, 'w', encoding='utf-8') as f:
    f.write(html)
print('wrote %s (%.0f KB)' % (out, len(html) / 1e3))
