(function () {
  'use strict';

  var MAX_FOTOS = 3;
  var LADO_MAXIMO = 1600;      // píxeis do lado maior depois de reduzir
  var BYTES_ALVO = 350 * 1024; // tamanho desejado de cada foto
  var GPS_TEMPO = 20000;       // tempo máximo a melhorar a precisão (ms)

  var config = window.OCORRENCIAS_CONFIG || {};
  var listas = window.OCORRENCIAS_LISTAS;
  var $ = function (id) { return document.getElementById(id); };

  var estado = { fotos: [], localizacao: null, aObterGps: false, aEnviar: false };
  var vigia = null;
  var temporizadorGps = null;

  // ---------- Identificador do telemóvel (só para limitar abusos) ----------
  function novoId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function dispositivo() {
    try {
      var id = localStorage.getItem('ocorrencias.dispositivo');
      if (!id) { id = novoId(); localStorage.setItem('ocorrencias.dispositivo', id); }
      return id;
    } catch (e) { return novoId(); }
  }

  // ---------- Listas ----------
  function preencherListas() {
    var caixa = $('lista-problemas');
    listas.problemas.forEach(function (nome, i) {
      var label = document.createElement('label');
      label.className = 'opcao';
      var input = document.createElement('input');
      input.type = 'checkbox'; input.name = 'problema'; input.value = nome; input.id = 'problema-' + i;
      var span = document.createElement('span');
      span.textContent = nome;
      label.appendChild(input); label.appendChild(span);
      caixa.appendChild(label);
    });
    var select = $('campo-percurso');
    listas.percursos.forEach(function (nome) {
      var op = document.createElement('option');
      op.value = nome; op.textContent = nome;
      select.appendChild(op);
    });
  }

  // ---------- Fotos ----------
  function carregarImagem(ficheiro) {
    if (window.createImageBitmap) {
      return createImageBitmap(ficheiro, { imageOrientation: 'from-image' }).catch(function () {
        return createImageBitmap(ficheiro);
      }).catch(function () { return carregarComImg(ficheiro); });
    }
    return carregarComImg(ficheiro);
  }
  function carregarComImg(ficheiro) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(ficheiro);
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('imagem')); };
      img.src = url;
    });
  }
  function paraBlob(canvas, qualidade) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', qualidade); });
  }
  function reduzir(ficheiro) {
    return carregarImagem(ficheiro).then(function (img) {
      var w = img.width, h = img.height;
      var escala = Math.min(1, LADO_MAXIMO / Math.max(w, h));
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(w * escala);
      canvas.height = Math.round(h * escala);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      if (img.close) img.close();
      var qualidades = [0.78, 0.68, 0.58, 0.48];
      var i = 0;
      function tentar() {
        return paraBlob(canvas, qualidades[i]).then(function (blob) {
          if (!blob) throw new Error('imagem');
          if (blob.size <= BYTES_ALVO || i === qualidades.length - 1) return blob;
          i += 1;
          return tentar();
        });
      }
      return tentar();
    });
  }
  function blobParaBase64(blob) {
    return new Promise(function (resolve, reject) {
      var leitor = new FileReader();
      leitor.onload = function () { resolve(String(leitor.result).split(',')[1]); };
      leitor.onerror = reject;
      leitor.readAsDataURL(blob);
    });
  }

  function desenharFotos() {
    var lista = $('lista-fotos');
    lista.textContent = '';
    estado.fotos.forEach(function (foto, i) {
      var li = document.createElement('li');
      if (foto.url) {
        var img = document.createElement('img');
        img.src = foto.url; img.alt = 'Foto ' + (i + 1);
        li.appendChild(img);
        var bt = document.createElement('button');
        bt.type = 'button'; bt.className = 'remover';
        bt.setAttribute('aria-label', 'Remover a foto ' + (i + 1));
        bt.textContent = '×';
        bt.addEventListener('click', function () { removerFoto(i); });
        li.appendChild(bt);
      } else {
        li.className = 'a-processar';
        li.textContent = 'A preparar a foto…';
      }
      lista.appendChild(li);
    });
    var cheio = estado.fotos.length >= MAX_FOTOS;
    $('botao-foto').classList.toggle('desativado', cheio);
    $('campo-foto').disabled = cheio;
    $('texto-botao-foto').textContent = cheio ? 'Já tem 3 fotos'
      : estado.fotos.length ? 'Juntar outra foto' : 'Tirar ou escolher foto';
  }
  function removerFoto(i) {
    var foto = estado.fotos[i];
    if (foto && foto.url) URL.revokeObjectURL(foto.url);
    estado.fotos.splice(i, 1);
    desenharFotos();
  }
  function juntarFoto(ficheiro) {
    if (!ficheiro) return;
    esconderErro('erro-fotos');
    if (estado.fotos.length >= MAX_FOTOS) return;
    if (!/^image\//.test(ficheiro.type || 'image/')) {
      mostrarErro('erro-fotos', 'Esse ficheiro não é uma foto.');
      return;
    }
    var marcador = { url: null, blob: null };
    estado.fotos.push(marcador);
    desenharFotos();
    reduzir(ficheiro).then(function (blob) {
      if (estado.fotos.indexOf(marcador) < 0) return;
      marcador.blob = blob;
      marcador.url = URL.createObjectURL(blob);
      desenharFotos();
    }).catch(function () {
      var i = estado.fotos.indexOf(marcador);
      if (i >= 0) estado.fotos.splice(i, 1);
      desenharFotos();
      mostrarErro('erro-fotos', 'Não foi possível abrir esta foto. Experimente tirar outra.');
    });
  }

  // ---------- Localização ----------
  function mostrarGps(texto, classe, comBotao) {
    $('texto-gps').textContent = texto;
    $('estado-gps').className = 'gps' + (classe ? ' ' + classe : '');
    $('botao-gps').hidden = !comBotao;
  }
  function pararGps() {
    if (vigia !== null) { navigator.geolocation.clearWatch(vigia); vigia = null; }
    if (temporizadorGps) { clearTimeout(temporizadorGps); temporizadorGps = null; }
    estado.aObterGps = false;
  }
  function textoPrecisao(p) {
    return 'Localização registada (precisão de ±\u00a0' + Math.max(1, Math.round(p)) + '\u00a0m).';
  }
  function obterGps() {
    if (!('geolocation' in navigator)) {
      mostrarGps('Este telemóvel não permite obter a localização. Pode enviar na mesma.', 'falhou', false);
      return;
    }
    pararGps();
    estado.aObterGps = true;
    mostrarGps('A obter a localização…', '', false);
    vigia = navigator.geolocation.watchPosition(function (pos) {
      var c = pos.coords;
      if (!estado.localizacao || c.accuracy <= estado.localizacao.precisao) {
        estado.localizacao = {
          latitude: Math.round(c.latitude * 1e6) / 1e6,
          longitude: Math.round(c.longitude * 1e6) / 1e6,
          precisao: Math.round(c.accuracy),
          momento: new Date(pos.timestamp || Date.now()).toISOString(),
        };
      }
      mostrarGps(textoPrecisao(estado.localizacao.precisao), 'ok', true);
      $('botao-gps').textContent = 'Atualizar';
      if (c.accuracy <= 15) pararGps();
    }, function (erro) {
      pararGps();
      if (estado.localizacao) return;
      var msg = erro.code === 1
        ? 'Não deu autorização para usar a localização. Pode autorizar nas definições do navegador ou enviar na mesma.'
        : 'Não foi possível obter a localização. Pode tentar outra vez ou enviar na mesma.';
      mostrarGps(msg, 'falhou', true);
      $('botao-gps').textContent = 'Tentar novamente';
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: GPS_TEMPO });
    temporizadorGps = setTimeout(function () {
      pararGps();
      if (!estado.localizacao) {
        mostrarGps('Não foi possível obter a localização. Pode tentar outra vez ou enviar na mesma.', 'falhou', true);
        $('botao-gps').textContent = 'Tentar novamente';
      }
    }, GPS_TEMPO);
  }

  // ---------- Erros ----------
  function mostrarErro(id, texto) { var e = $(id); e.textContent = texto; e.hidden = false; }
  function esconderErro(id) { var e = $(id); e.textContent = ''; e.hidden = true; }
  function emailValido(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254; }

  function validar() {
    var primeiro = null;
    ['erro-fotos', 'erro-problema', 'erro-percurso', 'erro-email', 'erro-geral'].forEach(esconderErro);
    $('campo-percurso').classList.remove('com-erro');
    $('campo-email').classList.remove('com-erro');

    var prontas = estado.fotos.filter(function (f) { return f.blob; });
    if (estado.fotos.length !== prontas.length) {
      mostrarErro('erro-fotos', 'Aguarde um momento: ainda estamos a preparar uma foto.');
      primeiro = primeiro || $('botao-foto');
    } else if (!prontas.length) {
      mostrarErro('erro-fotos', 'Junte pelo menos uma foto do problema.');
      primeiro = primeiro || $('botao-foto');
    }
    var problemas = Array.prototype.map.call(document.querySelectorAll('input[name="problema"]:checked'), function (i) { return i.value; });
    if (!problemas.length) {
      mostrarErro('erro-problema', 'Escolha pelo menos um tipo de problema.');
      primeiro = primeiro || $('lista-problemas');
    }
    if (!$('campo-percurso').value) {
      mostrarErro('erro-percurso', 'Escolha o percurso. Se não souber, escolha «Não sei».');
      $('campo-percurso').classList.add('com-erro');
      primeiro = primeiro || $('campo-percurso');
    }
    var email = $('campo-email').value.trim();
    if (email && !emailValido(email)) {
      mostrarErro('erro-email', 'Este email não parece correto. Corrija-o ou deixe o campo vazio.');
      $('campo-email').classList.add('com-erro');
      primeiro = primeiro || $('campo-email');
    }
    if (primeiro) {
      primeiro.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var foco = primeiro.querySelector ? (primeiro.querySelector('input') || primeiro) : primeiro;
      if (foco.focus) foco.focus({ preventScroll: true });
      return null;
    }
    return { problemas: problemas, percurso: $('campo-percurso').value, email: email, fotos: prontas };
  }

  // ---------- Envio ----------
  function enviar(evento) {
    evento.preventDefault();
    if (estado.aEnviar) return;
    var dados = validar();
    if (!dados) return;
    if (!config.enderecoServidor || /COLE_AQUI/.test(config.enderecoServidor)) {
      mostrarErro('erro-geral', 'A aplicação ainda não está configurada (falta o endereço do servidor).');
      return;
    }
    estado.aEnviar = true;
    var botao = $('botao-enviar');
    botao.disabled = true;
    botao.textContent = 'A enviar…';
    var id = novoId();

    Promise.all(dados.fotos.map(function (f) { return blobParaBase64(f.blob); })).then(function (fotos) {
      var pedido = {
        versao: 1,
        id: id,
        dispositivo: dispositivo(),
        criadoEm: new Date().toISOString(),
        problemas: dados.problemas,
        problema: dados.problemas.join(', '),   // texto para o resumo «Os seus avisos»
        percurso: dados.percurso,
        nota: $('campo-nota').value.trim().slice(0, 500),
        email: dados.email,
        localizacao: estado.localizacao,
        fotos: fotos.map(function (b64) { return { tipo: 'image/jpeg', dados: b64 }; }),
        website: $('campo-website').value,
      };
      // Primeiro guarda no telemóvel; só depois tenta enviar. Assim nada se perde sem rede.
      return FilaAvisos.juntar(pedido, config.enderecoServidor);
    }).then(function () {
      return FilaAvisos.enviarUm(id, true);
    }).then(function (r) {
      if (r.estado === 'enviado') {
        mostrarSucesso(r.referencia, !!dados.email, false);
      } else if (r.estado === 'recusado') {
        // O servidor recusou (dados inválidos): o caminhante corrige e volta a enviar.
        return FilaAvisos.apagar(id).then(function () {
          mostrarErro('erro-geral', r.erro);
          $('erro-geral').scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      } else {
        pedirEnvioEmSegundoPlano();
        $('motivo-guardado').textContent = r.semRede ? 'Está sem rede neste momento.' : (r.erro || 'Não foi possível enviar agora.');
        mostrarSucesso('', !!dados.email, true);
      }
    }).catch(function () {
      mostrarErro('erro-geral', 'Não foi possível guardar o aviso neste telemóvel. Tente outra vez.');
      $('erro-geral').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }).then(function () {
      estado.aEnviar = false;
      botao.disabled = false;
      botao.textContent = 'Enviar aviso';
      desenharAvisos();
    });
  }

  function mostrarSucesso(referencia, comEmail, guardado) {
    pararGps();
    $('referencia').textContent = referencia || '';
    $('bloco-enviado').hidden = guardado;
    $('bloco-guardado').hidden = !guardado;
    $('icone-sucesso').textContent = guardado ? '⏳' : '✓';
    $('icone-sucesso').classList.toggle('guardado', guardado);
    $('texto-email-sucesso').hidden = !comEmail;
    $('ecra-formulario').hidden = true;
    $('ecra-sucesso').hidden = false;
    window.scrollTo(0, 0);
    $('ecra-sucesso').focus();
  }

  // ---------- Avisos guardados no telemóvel ----------
  var TEXTO_ESTADO = { pendente: 'À espera de rede', enviado: 'Enviado', recusado: 'Não aceite' };

  function desenharAvisos() {
    if (!window.FilaAvisos || !window.indexedDB) return Promise.resolve();
    return FilaAvisos.listar().then(function (avisos) {
      var lista = $('lista-avisos');
      lista.textContent = '';
      avisos.forEach(function (a) {
        var li = document.createElement('li');
        var resumo = document.createElement('span');
        resumo.textContent = a.resumo.problema + ' · ' + a.resumo.percurso.replace(/ LSA .*/, '');
        var est = document.createElement('span');
        est.className = 'aviso-estado ' + a.estado;
        est.textContent = TEXTO_ESTADO[a.estado] + (a.referencia ? ' · ' + a.referencia : '');
        li.appendChild(resumo); li.appendChild(est);
        if (a.estado === 'recusado') {
          var erro = document.createElement('span');
          erro.className = 'aviso-erro';
          erro.textContent = a.erro;
          var bt = document.createElement('button');
          bt.type = 'button'; bt.className = 'ligacao'; bt.textContent = 'Remover';
          bt.addEventListener('click', function () { FilaAvisos.apagar(a.id).then(desenharAvisos); });
          li.appendChild(erro); li.appendChild(bt);
        }
        lista.appendChild(li);
      });
      var pendentes = avisos.filter(function (a) { return a.estado === 'pendente'; }).length;
      $('painel-avisos').hidden = !avisos.length;
      $('botao-tentar').hidden = !pendentes;
      $('botao-limpar').hidden = !avisos.some(function (a) { return a.estado === 'enviado'; });
      agendarNovaTentativa(pendentes);
    }).catch(function () {});
  }

  var temporizadorFila = null;
  function agendarNovaTentativa(pendentes) {
    if (temporizadorFila) { clearTimeout(temporizadorFila); temporizadorFila = null; }
    if (pendentes) temporizadorFila = setTimeout(function () { enviarFila(false); }, 60000);
  }

  var aEnviarFila = false;
  function enviarFila(forcar) {
    if (aEnviarFila || !window.FilaAvisos || !window.indexedDB) return;
    aEnviarFila = true;
    FilaAvisos.enviarPendentes(forcar).catch(function () {}).then(function () {
      aEnviarFila = false;
      desenharAvisos();
    });
  }

  function pedirEnvioEmSegundoPlano() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then(function (reg) {
      if (reg.sync && reg.sync.register) return reg.sync.register('enviar-avisos');
    }).catch(function () {});
  }

  function registarServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('sw.js').catch(function () {});
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e.data && e.data.tipo === 'fila-atualizada') desenharAvisos();
    });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  }

  function recomecar() {
    estado.fotos.forEach(function (f) { if (f.url) URL.revokeObjectURL(f.url); });
    estado.fotos = [];
    estado.localizacao = null;
    $('formulario').reset();
    $('contador-nota').textContent = '0';
    desenharFotos();
    ['erro-fotos', 'erro-problema', 'erro-percurso', 'erro-email', 'erro-geral'].forEach(esconderErro);
    $('ecra-sucesso').hidden = true;
    $('ecra-formulario').hidden = false;
    window.scrollTo(0, 0);
    desenharAvisos();
    obterGps();
  }

  // ---------- Arranque ----------
  preencherListas();
  desenharFotos();
  $('campo-foto').addEventListener('change', function () {
    var f = this.files && this.files[0];
    juntarFoto(f);
    this.value = '';
  });
  $('campo-nota').addEventListener('input', function () { $('contador-nota').textContent = String(this.value.length); });
  $('botao-gps').addEventListener('click', function () { estado.localizacao = null; obterGps(); });
  $('formulario').addEventListener('submit', enviar);
  $('formulario').addEventListener('change', function (e) {
    if (e.target.name === 'problema') esconderErro('erro-problema');
    if (e.target.id === 'campo-percurso') { esconderErro('erro-percurso'); e.target.classList.remove('com-erro'); }
  });
  $('botao-novo').addEventListener('click', recomecar);
  $('botao-tentar').addEventListener('click', function () { enviarFila(true); });
  // Apaga deste telemóvel os avisos já enviados (os que esperam por rede ficam).
  $('botao-limpar').addEventListener('click', function () {
    FilaAvisos.listar().then(function (avisos) {
      return avisos.filter(function (a) { return a.estado === 'enviado'; })
        .reduce(function (c, a) { return c.then(function () { return FilaAvisos.apagar(a.id); }); }, Promise.resolve());
    }).then(desenharAvisos);
  });
  window.addEventListener('online', function () { enviarFila(true); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) enviarFila(false); });
  registarServiceWorker();
  desenharAvisos();
  enviarFila(false);
  obterGps();
})();
