/* Atrium design canvas: artboard renderer, prototype logic and toolbar behavior.
   One function, screen(state, opts), draws every artboard; the prototype re-draws it on each click.
   All names are fictional. Plain JS, no network. */
(function () {
  'use strict';
  var WS = {
    ft: { n: 'Family Trips', i: 'FT', c: '#5559DF', r: 'Owner' },
    hr: { n: 'Home Renovation', i: 'HR', c: '#0F6E8C', r: 'Owner' },
    bc: { n: 'Book Club', i: 'BC', c: '#B3367A', r: 'Member' },
    og: { n: 'Old Garden Project', i: 'OG', c: '#2E7D32', r: 'Owner' },
    tx: { n: '2025 Taxes', i: '25', c: '#B25E00', r: 'Owner' },
  };
  var ORDER = ['ft', 'hr', 'bc', 'og', 'tx'];
  var SIZES = { desktop: [1280, 640], tablet: [820, 640], phone: [390, 780] };
  var I = {
    dots: '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg>',
    arch: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2" y="3" width="12" height="3" rx="1"/><path d="M3 6v6.5a1 1 0 001 1h8a1 1 0 001-1V6M6.5 9h3"/></svg>',
    restore:
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M3 8a5 5 0 105-5H5M5 1l-2 2 2 2"/></svg>',
    del: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5"/></svg>',
    chev: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 5l4 4 4-4"/></svg>',
    burger:
      '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" role="img" aria-label="Menu"><path d="M3 5h14M3 10h14M3 15h14"/></svg>',
  };

  function tile(id, size, radius, fs) {
    var w = WS[id];
    return (
      '<div class="a-tile" style="width:' +
      size +
      'px;height:' +
      size +
      'px;border-radius:' +
      radius +
      'px;font-size:' +
      fs +
      'px;background:' +
      w.c +
      '">' +
      w.i +
      '</div>'
    );
  }
  function act(a, extra) {
    return ' data-act="' + a + '"' + (extra || '');
  }

  function menuHtml(st, pad, top) {
    var archived = !!st.arch[st.cur];
    return (
      '<div class="a-menu" style="top:' +
      top +
      'px;--pad:' +
      pad +
      'px" role="menu">' +
      '<div class="a-mi">Workspace settings</div><div class="a-mi">Archive &amp; Trash</div><div class="a-sep"></div>' +
      (archived
        ? '<div class="a-mi hv"' +
          act('restore:' + st.cur) +
          '>' +
          I.restore +
          'Restore workspace</div>'
        : '<div class="a-mi hv"' + act('archive-open') + '>' + I.arch + 'Archive workspace</div>') +
      '<div class="a-mi dng"' +
      act('delete-open') +
      '>' +
      I.del +
      'Delete workspace</div></div>'
    );
  }

  function wsPage(st, pad, phone) {
    var w = WS[st.cur],
      archived = !!st.arch[st.cur],
      h = '';
    if (archived) {
      h +=
        '<div class="a-banner"><span style="font-weight:500">This workspace is archived and read-only.</span><button class="a-btn p"' +
        act('restore:' + st.cur) +
        '>Restore</button></div>';
    }
    h +=
      '<div class="a-head"><div style="display:flex;align-items:center;gap:12px;min-width:0">' +
      tile(st.cur, 40, 8, 14) +
      '<div class="a-h1">' +
      w.n +
      '</div></div>' +
      '<button class="a-ic" aria-label="Workspace options"' +
      act('open-menu') +
      '>' +
      I.dots +
      '</button></div>' +
      '<div class="a-tabs"><span class="on">Boards</span><span>Docs</span><span>Dashboards</span></div>' +
      '<div class="a-cards' +
      (archived ? ' a-dim' : '') +
      '">' +
      '<div class="a-card"><b>Itinerary</b><div>12 items</div></div><div class="a-card"><b>Packing list</b><div>24 items</div></div><div class="a-card"><b>Budget</b><div>8 items</div></div>' +
      '<div class="a-card new">New board</div></div>';
    if (st.menu)
      h += menuHtml(st, pad, (archived ? 56 : 0) + (phone ? 64 : 72) - (archived ? 0 : 0));
    return h;
  }

  function listPage(st) {
    var h = '<div class="a-h1" style="margin-bottom:16px">All workspaces</div>';
    ORDER.filter(function (k) {
      return !st.arch[k];
    }).forEach(function (k) {
      h +=
        '<div class="a-li"' +
        act('open-ws:' + k) +
        '>' +
        tile(k, 28, 6, 12) +
        '<div class="t"><b>' +
        WS[k].n +
        '</b></div><small style="color:var(--sec)">' +
        WS[k].r +
        '</small></div>';
    });
    var keys = ORDER.filter(function (k) {
      return st.arch[k];
    });
    var count = st.section === 'loading' || st.section === 'error' ? '…' : keys.length;
    h += '<div class="a-ah">' + I.chev + 'Archived (' + count + ')</div>';
    if (st.section === 'loading') {
      h +=
        '<div style="display:flex;flex-direction:column;gap:12px;padding-top:8px" role="img" aria-label="Loading archived workspaces"><div class="a-skel" style="width:60%"></div><div class="a-skel" style="width:45%"></div></div>';
    } else if (st.section === 'error') {
      h +=
        '<div class="a-err"><span>Couldn\'t load archived workspaces.</span><button class="a-btn">Try again</button></div>';
    } else if (!keys.length) {
      h +=
        '<div style="padding:20px 0;color:var(--sec)">Nothing is archived. Workspaces you archive show up here.</div>';
    } else {
      keys.forEach(function (k) {
        h +=
          '<div class="a-li arch">' +
          tile(k, 28, 6, 12) +
          '<div class="t"><b' +
          act('open-ws:' + k) +
          '>' +
          WS[k].n +
          '</b><small>Archived ' +
          st.arch[k] +
          '</small></div><button class="a-btn"' +
          act('restore:' + k) +
          '>Restore</button></div>';
      });
    }
    return h;
  }

  function dialog(st) {
    var n = WS[st.cur].n,
      d = st.dlg;
    if (d === 'delete') {
      return (
        '<div class="a-scrim"><div class="a-dlg"><h3>Delete ' +
        n +
        '?</h3><p>Deleting is not available yet.</p><div class="ac"><button class="a-btn"' +
        act('dlg-close') +
        '>Close</button></div></div></div>'
      );
    }
    return (
      '<div class="a-scrim"><div class="a-dlg"><h3>Archive ' +
      n +
      '?</h3><p>It leaves your sidebar and becomes read-only. You can restore it anytime.</p>' +
      (d === 'confirmError'
        ? '<div class="er">Couldn\'t archive this workspace. Try again.</div>'
        : '') +
      '<div class="ac"><button class="a-btn"' +
      act('dlg-close') +
      '>Cancel</button><button class="a-btn p"' +
      act('archive-do') +
      '>' +
      (d === 'confirmError' ? 'Try again' : 'Archive') +
      '</button></div></div></div>'
    );
  }

  function screen(st, o) {
    var dim = SIZES[o.device],
      phone = o.device === 'phone',
      tablet = o.device === 'tablet';
    var pad = phone ? 16 : 24,
      w = WS[st.cur],
      archived = !!st.arch[st.cur];
    var h =
      '<div class="a a-' + o.theme + '" style="width:' + dim[0] + 'px;height:' + dim[1] + 'px">';
    h +=
      '<div class="a-top"><div class="a-logo">' +
      (phone ? I.burger : '') +
      '<b>Atrium</b><span>workboards</span></div><div class="a-av">AQ</div></div>';
    h += '<div class="a-body">';
    if (!phone) {
      h +=
        '<div class="a-side" style="width:' +
        (tablet ? 200 : 255) +
        'px">' +
        '<div class="a-row">Home</div><div class="a-row">My work</div><div class="a-lbl">Workspace</div>' +
        '<div class="a-sw">' +
        tile(st.cur, 20, 4, 10) +
        '<div class="n">' +
        w.n +
        '</div>' +
        (archived ? '<small>Archived</small>' : '') +
        '</div>' +
        '<div class="a-row sel" style="margin-top:4px">Boards</div><div class="a-row">Docs</div>' +
        '<div class="a-row"' +
        act('go-list') +
        '>All workspaces</div></div>';
    }
    h +=
      '<div class="a-main" style="padding:' +
      pad +
      'px;border-radius:' +
      (phone ? 0 : '12px 0 0 0') +
      (phone ? '' : '') +
      ';--pad:' +
      pad +
      'px">';
    h += st.page === 'ws' ? wsPage(st, pad, phone) : listPage(st);
    if (st.toast) {
      h +=
        '<div class="a-toast"><span>' +
        WS[st.toast].n +
        ' archived</span><button' +
        act('undo') +
        '>Undo</button></div>';
    }
    h += '</div></div>';
    if (st.dlg) h += dialog(st);
    return h + '</div>';
  }

  /* ---- the boards ---- */
  function base(over) {
    var s = {
      page: 'ws',
      cur: 'ft',
      menu: false,
      dlg: null,
      toast: null,
      arch: {},
      section: 'rows',
    };
    for (var k in over) s[k] = over[k];
    return s;
  }
  var A2 = { og: 'Nov 12', tx: 'Oct 3' };
  var V = {
    menu: base({ menu: true }),
    confirm: base({ dlg: 'confirm' }),
    confirmError: base({ dlg: 'confirmError' }),
    del: base({ dlg: 'delete' }),
    toast: base({
      page: 'list',
      cur: 'hr',
      toast: 'ft',
      arch: { ft: 'just now', og: 'Nov 12', tx: 'Oct 3' },
    }),
    archived: base({ page: 'list', arch: A2 }),
    empty: base({ page: 'list' }),
    loading: base({ page: 'list', section: 'loading' }),
    error: base({ page: 'list', section: 'error' }),
    banner: base({ cur: 'og', arch: A2 }),
    bannerMenu: base({ cur: 'og', arch: A2, menu: true }),
  };
  var SECTIONS = [
    {
      id: 'prototype',
      num: '01',
      title: 'Prototype',
      intro:
        'Click through the whole flow: open the menu, archive Family Trips, undo, restore from the Archived section, open an archived workspace. Press V (Interact) first, then click. The Delete entry opens the existing dialog, which says it is not available yet while the switch is off.',
      boards: [
        { t: 'Desktop prototype', code: 'PR1', device: 'desktop', theme: 'light', proto: true },
        { t: 'Phone prototype', code: 'PR2', device: 'phone', theme: 'light', proto: true },
      ],
    },
    {
      id: 'menus',
      num: '02',
      title: 'Menu and dialogs',
      intro:
        'The workspace menu gains two owner-only entries, Archive workspace and Delete workspace. Archive asks once, with an error state; Delete opens the dialog that already exists.',
      boards: [
        { t: 'Workspace menu', code: 'M01', v: 'menu' },
        { t: 'Archive confirm', code: 'M02', v: 'confirm' },
        { t: 'Archive confirm, error', code: 'M03', v: 'confirmError' },
        { t: 'Delete (existing dialog, switch off)', code: 'M04', v: 'del' },
      ],
    },
    {
      id: 'archived',
      num: '03',
      title: 'Archived',
      intro:
        'After archiving, the workspace leaves the sidebar and the Archived section on All workspaces shows it with a Restore button. Opened by link, an archived workspace is read-only with a banner.',
      boards: [
        { t: 'After archiving: toast with Undo', code: 'A01', v: 'toast' },
        { t: 'Archived section', code: 'A02', v: 'archived' },
        { t: 'Archived section: empty', code: 'A03', v: 'empty' },
        { t: 'Archived section: loading', code: 'A04', v: 'loading' },
        { t: 'Archived section: error', code: 'A05', v: 'error' },
        { t: 'Archived workspace opened by link', code: 'A06', v: 'banner' },
        { t: 'Archived workspace: menu', code: 'A07', v: 'bannerMenu' },
      ],
    },
    {
      id: 'dark',
      num: '04',
      title: 'Dark',
      intro: 'The same screens in the dark theme. The toolbar switch above flips every artboard.',
      boards: [
        { t: 'Workspace menu', code: 'D01', v: 'menu', theme: 'dark' },
        { t: 'Archived section', code: 'D02', v: 'archived', theme: 'dark' },
        { t: 'Archived workspace', code: 'D03', v: 'banner', theme: 'dark' },
      ],
    },
    {
      id: 'devices',
      num: '05',
      title: 'Phone and tablet',
      intro:
        'Phone (390 wide) hides the sidebar; the menu and the Restore button stay one tap away. Tablet keeps a narrower sidebar.',
      boards: [
        { t: 'Phone: menu', code: 'P01', v: 'menu', device: 'phone' },
        { t: 'Phone: confirm', code: 'P02', v: 'confirm', device: 'phone' },
        { t: 'Phone: Archived', code: 'P03', v: 'archived', device: 'phone' },
        { t: 'Phone: archived workspace', code: 'P04', v: 'banner', device: 'phone' },
        { t: 'Tablet: Archived', code: 'T01', v: 'archived', device: 'tablet' },
      ],
    },
  ];

  var override = null; // null = as designed, or 'light' / 'dark'
  var protos = []; // live prototype instances
  function theme(b) {
    return override || b.theme || 'light';
  }

  function build() {
    var world = document.getElementById('canvasBody'),
      h = '';
    SECTIONS.forEach(function (s) {
      h +=
        '<section class="section" id="' +
        s.id +
        '"><div class="sec-head"><div class="num">' +
        s.num +
        '</div><h2>' +
        s.title +
        '</h2><p>' +
        s.intro +
        '</p></div><div class="boards">';
      s.boards.forEach(function (b, n) {
        var key = s.id + n;
        h +=
          '<div><div class="board-label">' +
          b.t +
          ' <i>' +
          b.code +
          '</i></div><div class="frame' +
          (b.proto ? ' proto' : '') +
          '" id="b-' +
          key +
          '" data-key="' +
          key +
          '"></div></div>';
      });
      h += '</div></section>';
    });
    world.innerHTML = h;
    SECTIONS.forEach(function (s) {
      s.boards.forEach(function (b, n) {
        var el = document.getElementById('b-' + s.id + n);
        b.el = el;
        b.device = b.device || 'desktop';
        if (b.proto) {
          b.state = base({ arch: { og: 'Nov 12', tx: 'Oct 3' } });
          protos.push(b);
        }
      });
    });
    paint();
  }
  function paint() {
    SECTIONS.forEach(function (s) {
      s.boards.forEach(function (b) {
        b.el.innerHTML = screen(b.proto ? b.state : V[b.v], { theme: theme(b), device: b.device });
      });
    });
  }
  function repaint(b) {
    b.el.innerHTML = screen(b.state, { theme: theme(b), device: b.device });
  }

  function step(b, a) {
    var st = b.state,
      p = a.split(':'),
      k = p[0],
      arg = p[1];
    if (k !== 'undo') st.toast = st.toast && k === 'open-menu' ? st.toast : null;
    if (k === 'open-menu') st.menu = !st.menu;
    else if (k === 'archive-open') {
      st.menu = false;
      st.dlg = 'confirm';
    } else if (k === 'delete-open') {
      st.menu = false;
      st.dlg = 'delete';
    } else if (k === 'dlg-close') st.dlg = null;
    else if (k === 'archive-do') {
      st.arch[st.cur] = 'just now';
      st.dlg = null;
      st.page = 'list';
      st.toast = st.cur;
      st.cur =
        ORDER.filter(function (x) {
          return !st.arch[x];
        })[0] || st.cur;
    } else if (k === 'undo') {
      delete st.arch[st.toast];
      st.cur = st.toast;
      st.toast = null;
      st.page = 'ws';
    } else if (k === 'restore') {
      delete st.arch[arg];
      st.menu = false;
    } else if (k === 'open-ws') {
      st.cur = arg;
      st.page = 'ws';
      st.menu = false;
    } else if (k === 'go-list') {
      st.page = 'list';
      st.menu = false;
    }
    repaint(b);
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!t) return;
    var fr = t.closest('.frame.proto');
    if (!fr) return;
    for (var i = 0; i < protos.length; i++)
      if (protos[i].el === fr) {
        step(protos[i], t.getAttribute('data-act'));
        return;
      }
  });

  build();

  /* ---- toolbar: section jumps and theme switch ---- */
  var links = [].slice.call(document.querySelectorAll('.tb-nav a'));
  links.forEach(function (a) {
    a.addEventListener('click', function (e) {
      var el = document.getElementById(a.getAttribute('href').slice(1));
      if (!el) return;
      e.preventDefault();
      links.forEach(function (l) {
        l.classList.toggle('on', l === a);
      });
      if (window.__canvasGoTo) window.__canvasGoTo(el);
      else el.scrollIntoView();
    });
  });
  var seg = document.getElementById('tbTheme');
  if (seg)
    seg.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      override = b.getAttribute('data-v') === 'as' ? null : b.getAttribute('data-v');
      [].forEach.call(seg.querySelectorAll('button'), function (x) {
        x.classList.toggle('on', x === b);
      });
      paint();
    });
})();
