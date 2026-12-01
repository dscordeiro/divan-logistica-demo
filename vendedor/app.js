/* Divan · Área do vendedor (JS puro, sem build) */
(function () {
  'use strict';
  var $app = document.getElementById('app'), $quem = document.getElementById('quem'), $toast = document.getElementById('toast');
  var state = { seller: null, shop: 'https://divanmoveis.com.br', q: '', timer: null, seq: 0 };

  var ICON = {
    busca: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1D1D1B" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    wa: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5 5.3 15.6A8 8 0 1 1 8.4 18.7Z"/></svg>',
    copiar: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>',
    ok: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
    x: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  function api(method, url, body) {
    var opt = { method: method, headers: { 'x-dv': '1' }, credentials: 'same-origin' };
    if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(url, opt).catch(function () { throw new Error('Sem conexão. Confira a internet do celular e tente de novo.'); }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && url.indexOf('/entrar') < 0) { state.seller = null; renderLogin(); throw new Error('sessao'); }
        if (!r.ok) throw new Error(j.error || 'Algo deu errado. Tente de novo.');
        return j;
      });
    });
  }
  function linkProduto(handle) { return state.shop + '/products/' + handle + '?v=' + state.seller.code; }
  function linkSite() { return state.shop + '/?v=' + state.seller.code; }

  var toastTimer;
  function toast(title, small) {
    $toast.innerHTML = '<div class="check">' + ICON.ok.replace('currentColor', '#1D1D1B') + '</div><div><b>' + esc(title) + '</b>' + (small ? '<small>' + esc(small) + '</small>' : '') + '</div>';
    $toast.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { $toast.hidden = true; }, 3500);
  }
  function copyFallback(text) {
    var t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.top = '0'; t.style.opacity = '0';
    document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
    var ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    t.remove(); return ok;
  }
  function copyText(text) {
    var viaApi = navigator.clipboard && window.isSecureContext ? navigator.clipboard.writeText(text) : Promise.reject();
    return viaApi.catch(function () { if (!copyFallback(text)) throw new Error('copia'); });
  }
  function mostrarLink(url) {
    $toast.innerHTML = '<div><b>Segure o dedo no link para copiar</b><small class="link-manual">' + esc(url) + '</small></div>';
    $toast.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { $toast.hidden = true; }, 15000);
  }

  // ---------- entrar ----------
  function renderLogin(msg) {
    $quem.hidden = true;
    $app.innerHTML = '<form class="login" id="f" novalidate>' +
      '<div><h1>Seus links<br>de venda</h1></div>' +
      '<p class="sub">Mande qualquer produto do site para o cliente. A venda fica anotada no seu nome.</p>' +
      '<div><label for="cod">Seu código do Winthor</label><input id="cod" class="campo" inputmode="numeric" autocomplete="username" maxlength="5" required></div>' +
      '<div><label for="pin">Senha de 4 números</label><div class="pin"><input id="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="current-password">' +
      '<span aria-hidden="true"></span><span aria-hidden="true"></span><span aria-hidden="true"></span><span aria-hidden="true"></span></div></div>' +
      '<p class="erro" id="erro" role="alert">' + esc(msg || '') + '</p>' +
      '<button class="btn btn-pri" id="entrar">Entrar</button>' +
      '<p class="ajuda">Esqueceu a senha? <b>Fale com o gerente da loja.</b></p></form>';
    var pinInp = document.getElementById('pin'), cells = Array.prototype.slice.call($app.querySelectorAll('.pin span'));
    function desenha() {
      var n = pinInp.value.length, foco = document.activeElement === pinInp;
      cells.forEach(function (c, i) { c.textContent = i < n ? '•' : ''; c.className = (i < n ? 'cheio' : '') + (foco && i === Math.min(n, 3) ? ' atual' : ''); });
    }
    pinInp.addEventListener('input', function () { pinInp.value = pinInp.value.replace(/\D/g, '').slice(0, 4); desenha(); if (pinInp.value.length === 4 && cod.value) document.getElementById('f').requestSubmit(); });
    pinInp.addEventListener('focus', desenha); pinInp.addEventListener('blur', desenha);
    var cod = document.getElementById('cod');
    cod.addEventListener('input', function () { cod.value = cod.value.replace(/\D/g, ''); });
    cod.focus(); desenha();
    document.getElementById('f').onsubmit = function (e) {
      e.preventDefault();
      var pin = pinInp.value, er = document.getElementById('erro'), btn = document.getElementById('entrar');
      if (!cod.value) { er.textContent = 'Digite seu código do Winthor.'; cod.focus(); return; }
      if (pin.length !== 4) { er.textContent = 'Digite os 4 números da senha.'; pinInp.focus(); return; }
      btn.disabled = true; btn.textContent = 'Entrando…'; er.textContent = '';
      api('POST', '/vendedor/api/entrar', { codigo: cod.value, pin: pin }).then(start, function (x) {
        btn.disabled = false; btn.textContent = 'Entrar'; er.textContent = x.message;
        pinInp.value = ''; pinInp.focus(); desenha();
      });
    };
  }

  // ---------- buscar e mandar ----------
  function start(r) {
    state.seller = r.seller; state.shop = r.shop || state.shop;
    $quem.innerHTML = '<b>' + esc(r.seller.name.split(' ')[0]) + '</b><span>' + esc(r.seller.store) + '</span> · cód. ' + esc(r.seller.code) + '<br><button id="sair" type="button">Sair</button>';
    $quem.hidden = false;
    document.getElementById('sair').onclick = function () { api('POST', '/vendedor/api/sair', {}).then(function () { state.seller = null; renderLogin(); }); };
    renderBusca();
  }
  function renderBusca() {
    $app.innerHTML =
      '<div class="busca"><form class="caixa" id="fb" role="search">' + ICON.busca +
      '<input id="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Nome do produto" aria-label="Buscar produto" value="' + esc(state.q) + '">' +
      '<button type="button" class="limpar" id="limpar" aria-label="Limpar busca"' + (state.q ? '' : ' hidden') + '>' + ICON.x + '</button></form></div>' +
      '<div class="site"><div><b>Site inteiro</b><small>Para o cliente escolher sozinho</small></div><button class="mini" id="site" type="button">' + ICON.wa + 'Mandar</button></div>' +
      '<p class="conta" id="conta" aria-live="polite"></p><div class="lista" id="lista"></div>';
    var q = document.getElementById('q'), limpar = document.getElementById('limpar');
    q.addEventListener('input', function () { state.q = q.value; limpar.hidden = !q.value; clearTimeout(state.timer); state.timer = setTimeout(buscar, 350); });
    document.getElementById('fb').onsubmit = function (e) { e.preventDefault(); clearTimeout(state.timer); q.blur(); buscar(); };
    limpar.onclick = function () { q.value = ''; state.q = ''; limpar.hidden = true; q.focus(); buscar(); };
    document.getElementById('site').onclick = function () { mandarWhats(linkSite(), null, null, 'Olá! Este é o site da Divan Móveis: '); };
    buscar();
  }
  function buscar() {
    var q = state.q.trim(), lista = document.getElementById('lista'), conta = document.getElementById('conta');
    if (!lista) return;
    if (q.length < 2) {
      conta.textContent = '';
      lista.innerHTML = '<div class="vazio"><b>Digite o nome do produto</b>Por exemplo: guarda-roupa, sofá retrátil, colchão casal, Midea 14 kg.</div>';
      return;
    }
    var my = ++state.seq;
    conta.textContent = 'Buscando…';
    lista.innerHTML = '<div class="esqueleto"></div><div class="esqueleto"></div><div class="esqueleto"></div>';
    api('GET', '/vendedor/api/busca?q=' + encodeURIComponent(q)).then(function (r) {
      if (my !== state.seq) return;
      var items = r.items || [];
      conta.textContent = items.length ? items.length + (items.length === 1 ? ' produto' : ' produtos') : '';
      if (!items.length) { lista.innerHTML = '<div class="vazio"><b>Nenhum produto à venda com esse nome</b>Tente uma palavra só, como "sofá" ou "colchão".</div>'; return; }
      lista.innerHTML = items.map(function (p, i) {
        return '<article class="item">' + (p.image ? '<img src="' + esc(p.image) + '" alt="" loading="lazy" width="76" height="76">' : '<div class="sem-foto"></div>') +
          '<div><p class="nome">' + esc(p.title) + '</p><p class="preco">' + brl.format(p.price) + (p.compare ? '<s>' + brl.format(p.compare) + '</s>' : '') + '</p></div>' +
          '<div class="acoes"><button class="btn btn-pri" data-wa="' + i + '" type="button">' + ICON.wa + 'WhatsApp</button>' +
          '<button class="btn btn-sec" data-cp="' + i + '" type="button">' + ICON.copiar + 'Copiar link</button></div></article>';
      }).join('');
      lista.querySelectorAll('[data-wa]').forEach(function (b) { b.onclick = function () { var p = items[b.dataset.wa]; mandarWhats(linkProduto(p.handle), p.handle, p.title, 'Olá! Separei este produto para você: '); }; });
      lista.querySelectorAll('[data-cp]').forEach(function (b) {
        b.onclick = function () {
          var p = items[b.dataset.cp], url = linkProduto(p.handle);
          copyText(url).then(function () {
            b.classList.add('feito'); b.innerHTML = ICON.ok + 'Copiado';
            setTimeout(function () { b.classList.remove('feito'); b.innerHTML = ICON.copiar + 'Copiar link'; }, 3000);
            toast('Link copiado. É só colar na conversa.', url.replace(/^https?:\/\//, ''));
            registrar('copiar', p.handle, p.title);
          }, function () { mostrarLink(url); registrar('copiar', p.handle, p.title); });
        };
      });
    }, function (x) {
      if (my !== state.seq || x.message === 'sessao') return;
      conta.textContent = '';
      lista.innerHTML = '<div class="vazio"><b>Não deu para buscar agora</b>' + esc(x.message) + '</div>';
    });
  }
  function mandarWhats(url, handle, title, frase) {
    registrar('whatsapp', handle, title);
    window.location.href = 'https://wa.me/?text=' + encodeURIComponent(frase + url);
  }
  function registrar(acao, handle, title) {
    var body = { acao: acao }; if (handle) { body.produto = handle; body.titulo = title; }
    var data = JSON.stringify(body);
    // keepalive: o registro chega mesmo quando o WhatsApp abre na hora
    fetch('/vendedor/api/link', { method: 'POST', headers: { 'x-dv': '1', 'content-type': 'application/json' }, credentials: 'same-origin', body: data, keepalive: true }).catch(function () {});
  }

  api('GET', '/vendedor/api/eu').then(start, function () { renderLogin(); });
})();
