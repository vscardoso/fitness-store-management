/* Demonstração do condicional (herói) e ano do rodapé. Sem dependências. */
(function () {
  'use strict';

  var brl = function (cents) {
    return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); // mantém o espaço sem quebra entre R$ e o valor
  };
  var plural = function (n, um, varios) { return n === 1 ? um : varios; };

  var anoEl = document.getElementById('ano');
  if (anoEl) anoEl.textContent = String(new Date().getFullYear());

  var demo = document.getElementById('demo');
  if (!demo) return;

  var pieces = Array.prototype.slice.call(demo.querySelectorAll('.piece'));
  var total = pieces.length;
  var state = pieces.map(function () { return null; }); // null | 'kept' | 'returned'
  var prices = pieces.map(function (p) { return parseInt(p.getAttribute('data-price'), 10); });

  var el = function (id) { return document.getElementById(id); };
  var falta = el('d-falta');
  var keptLabel = el('d-kept-label');
  var keptTotal = el('d-kept-total');
  var retLabel = el('d-ret-label');
  var retTotal = el('d-ret-total');
  var rest = el('d-rest');
  var go = el('d-go');
  var hint = el('d-hint');
  var done = el('d-done');

  function render() {
    var kept = 0, keptSum = 0, ret = 0, retSum = 0;
    state.forEach(function (s, i) {
      if (s === 'kept') { kept++; keptSum += prices[i]; }
      if (s === 'returned') { ret++; retSum += prices[i]; }
    });
    var pending = total - kept - ret;

    pieces.forEach(function (p, i) {
      Array.prototype.forEach.call(p.querySelectorAll('.seg button'), function (b) {
        b.setAttribute('aria-pressed', String(state[i] === b.getAttribute('data-act')));
      });
    });

    falta.textContent = pending > 0 ? 'Falta marcar ' + pending + ' de ' + total : 'Tudo marcado';
    keptLabel.textContent = 'Ficou com ' + kept + ' de ' + total + ' ' + plural(total, 'peça', 'peças');
    keptTotal.textContent = brl(keptSum);
    keptTotal.className = kept > 0 ? 'good' : '';
    retLabel.textContent = 'Voltou ao estoque (' + ret + ')';
    retTotal.textContent = brl(retSum);
    retTotal.className = ret > 0 ? 'back' : '';

    rest.hidden = !(pending > 0 && pending < total);
    rest.textContent = 'Ela ficou com o resto (' + pending + ')';

    if (pending > 0) {
      go.setAttribute('data-ready', 'false');
      go.disabled = true;
      go.textContent = 'Falta marcar ' + pending + ' ' + plural(pending, 'peça', 'peças');
      done.textContent = '';
      hint.hidden = false;
    } else {
      go.setAttribute('data-ready', 'true');
      go.disabled = false;
      go.textContent = kept > 0 ? 'Ir ao pagamento ' + brl(keptSum) : 'Concluir devolução';
      hint.hidden = true;
      done.textContent = kept > 0
        ? 'Pronto: o que ficou vira venda e o que voltou entra no estoque na hora de confirmar.'
        : 'Pronto: tudo voltou ao estoque e o envio é encerrado.';
    }
  }

  demo.addEventListener('click', function (ev) {
    var btn = ev.target.closest('.seg button');
    if (btn) {
      var idx = pieces.indexOf(btn.closest('.piece'));
      var act = btn.getAttribute('data-act');
      state[idx] = state[idx] === act ? null : act;
      render();
      return;
    }
    if (ev.target === rest) {
      state = state.map(function (s) { return s === null ? 'kept' : s; });
      render();
    }
  });

  go.addEventListener('click', function () {
    if (go.getAttribute('data-ready') !== 'true') return;
    state = state.map(function () { return null; });
    render();
  });

  render();
})();
