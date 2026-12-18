// Fila de avisos guardada no telemóvel (IndexedDB).
// Usada pela página e pelo service worker (sw.js), para enviar os avisos
// quando houver rede, mesmo que tenham sido preenchidos sem sinal.
(function (global) {
  'use strict';

  var BD = 'ocorrencias';
  var LOJA = 'avisos';
  var MANTER_ENVIADOS = 10;
  var DIAS_ENVIADOS = 30;
  var ESPERA_MAXIMA = 30 * 60 * 1000;

  function abrir() {
    return new Promise(function (resolve, reject) {
      var pedido = indexedDB.open(BD, 1);
      pedido.onupgradeneeded = function () {
        var bd = pedido.result;
        if (!bd.objectStoreNames.contains(LOJA)) bd.createObjectStore(LOJA, { keyPath: 'id' });
      };
      pedido.onsuccess = function () { resolve(pedido.result); };
      pedido.onerror = function () { reject(pedido.error); };
    });
  }

  function operacao(modo, fn) {
    return abrir().then(function (bd) {
      return new Promise(function (resolve, reject) {
        var tx = bd.transaction(LOJA, modo);
        var loja = tx.objectStore(LOJA);
        var resultado;
        Promise.resolve(fn(loja)).then(function (r) { resultado = r; });
        tx.oncomplete = function () { bd.close(); resolve(resultado); };
        tx.onerror = function () { bd.close(); reject(tx.error); };
        tx.onabort = function () { bd.close(); reject(tx.error || new Error('abortado')); };
      });
    });
  }

  function pedidoParaPromise(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function guardar(registo) {
    return operacao('readwrite', function (loja) { loja.put(registo); });
  }
  function obter(id) {
    return operacao('readonly', function (loja) { return pedidoParaPromise(loja.get(id)); });
  }
  function apagar(id) {
    return operacao('readwrite', function (loja) { loja.delete(id); });
  }
  function listar() {
    return operacao('readonly', function (loja) { return pedidoParaPromise(loja.getAll()); }).then(function (todos) {
      return (todos || []).sort(function (a, b) { return b.criadoEm < a.criadoEm ? -1 : 1; });
    });
  }

  // Junta um aviso à fila. corpo = texto JSON a enviar ao servidor.
  function juntar(pedido, url) {
    var agora = new Date().toISOString();
    return guardar({
      id: pedido.id,
      estado: 'pendente',
      criadoEm: agora,
      atualizadoEm: agora,
      resumo: { problema: pedido.problema, percurso: pedido.percurso },
      url: url,
      corpo: JSON.stringify(pedido),
      tentativas: 0,
      proximaTentativa: 0,
      referencia: '',
      erro: '',
    });
  }

  // Envia um aviso. Devolve {estado: 'enviado'|'pendente'|'recusado', referencia, erro}.
  function enviarUm(id, forcar) {
    return obter(id).then(function (reg) {
      if (!reg) return { estado: 'desconhecido' };
      if (reg.estado !== 'pendente') return reg;
      if (!forcar && reg.proximaTentativa > Date.now()) return reg;
      return fetch(reg.url, { method: 'POST', body: reg.corpo, redirect: 'follow' })
        .then(function (resposta) {
          return resposta.json().catch(function () { return { ok: false, temporario: true }; });
        }, function () {
          return { ok: false, temporario: true, semRede: true };
        })
        .then(function (r) {
          return obter(id).then(function (atual) {
            if (!atual) return { estado: 'desconhecido' };
            atual.atualizadoEm = new Date().toISOString();
            if (r && r.ok) {
              atual.estado = 'enviado';
              atual.referencia = String(r.referencia || '');
              atual.erro = '';
              delete atual.corpo; // a foto já não é precisa no telemóvel
            } else if (r && r.temporario) {
              atual.tentativas += 1;
              var espera = r.semRede ? 0 : Math.min(ESPERA_MAXIMA, 30000 * Math.pow(2, atual.tentativas - 1));
              atual.proximaTentativa = Date.now() + espera;
              atual.erro = r.erro || '';
              atual.semRede = !!r.semRede;
            } else {
              atual.estado = 'recusado';
              atual.erro = (r && r.erro) || 'O aviso não foi aceite.';
            }
            return guardar(atual).then(function () { return atual; });
          });
        });
    });
  }

  function comBloqueio(fn) {
    if (global.navigator && navigator.locks && navigator.locks.request) {
      return navigator.locks.request('ocorrencias-envio', fn);
    }
    return fn();
  }

  // Envia todos os pendentes e limpa os enviados antigos.
  // Devolve o número de avisos que continuam por enviar.
  function enviarPendentes(forcar) {
    return comBloqueio(function () {
      return listar().then(function (todos) {
        var pendentes = todos.filter(function (r) { return r.estado === 'pendente'; }).reverse();
        return pendentes.reduce(function (cadeia, reg) {
          return cadeia.then(function () { return enviarUm(reg.id, forcar); });
        }, Promise.resolve());
      }).then(limpar).then(function () {
        return listar().then(function (todos) {
          return todos.filter(function (r) { return r.estado === 'pendente'; }).length;
        });
      });
    });
  }

  function limpar() {
    return listar().then(function (todos) {
      var limite = Date.now() - DIAS_ENVIADOS * 86400000;
      var enviados = todos.filter(function (r) { return r.estado === 'enviado'; });
      var apagarIds = enviados.filter(function (r, i) {
        return i >= MANTER_ENVIADOS || Date.parse(r.atualizadoEm) < limite;
      }).map(function (r) { return r.id; });
      return apagarIds.reduce(function (c, id) { return c.then(function () { return apagar(id); }); }, Promise.resolve());
    });
  }

  global.FilaAvisos = {
    juntar: juntar, enviarUm: enviarUm, enviarPendentes: enviarPendentes,
    listar: listar, apagar: apagar, obter: obter,
  };
})(typeof self !== 'undefined' ? self : window);
