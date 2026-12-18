# Archive workspaces: design canvas

Source for the interactive design canvas of the workspace archive feature
(`docs/specs/WS-archive-1-archive-workspaces.md`). All names are fictional.

- `python3 build.py` writes `dist/index.html`, one self-contained page (no network, no dependencies).
  `dist/` is gitignored: rebuild it, then publish the page as an artifact.
- `screens.js` draws every artboard from one function, `screen(state, {theme, device})`, and runs the prototype.
- `pan.js` is the infinite-canvas navigation: Hand (H) and Interact (V) tools, zoom buttons, Fit, 100%,
  Ctrl or Cmd + scroll, pinch, section jumps. It is adapted from the owner's Meridian canvas.
- `canvas.css` holds the page chrome (toolbars) and the artboard styles.

Architecture notes for reuse: the app-playbook skill, section 8.
