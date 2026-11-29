import { initializeApp } from "firebase/app";
import {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail,
  onAuthStateChanged, signOut,
} from "firebase/auth";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, addDoc, updateDoc, deleteDoc, getDoc, getDocs, setDoc, writeBatch,
  arrayUnion, arrayRemove,
} from "firebase/firestore";
import { firebaseConfig } from "./firebase-config.js";
import { contasIniciais, entradasIniciais } from "./seed.js";
import { lerComprovante } from "./captura.js";

const app = initializeApp(firebaseConfig);
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

const CATEGORIAS = ["Carro", "Casa", "Dívidas e empréstimos", "Cartões e lojas", "Pensões", "Impostos", "Saúde", "Pets", "Mercado", "Outros"];
const MESES_NOME = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MESES_LONGO = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const ICONE_CAT = { "Carro": "🚗", "Casa": "🏠", "Dívidas e empréstimos": "🏦", "Cartões e lojas": "💳", "Pensões": "👶", "Impostos": "🧾", "Saúde": "💊", "Pets": "🐾", "Mercado": "🛒", "Outros": "•" };

const state = {
  user: null,
  contas: [],
  entradas: [],
  mes: mesDeHoje(),
  aba: "inicio",
  sub: "contas",
  unsub: [],
};

const $ = (s) => document.querySelector(s);

// Versão das telas. "online" = carregada do GitHub Pages (atualiza sozinha);
// "no celular" = telas que vieram dentro do APK.
const VERSAO = 8;
const ONLINE = location.hostname.endsWith("github.io");
document.body.classList.add(ONLINE ? "versao-online" : "versao-local");
const TEXTO_VERSAO = `Versão ${VERSAO} · ${ONLINE ? "online, atualiza sozinha" : "instalada no celular"}`;
document.querySelectorAll(".versao").forEach((el) => { el.textContent = TEXTO_VERSAO; });
const brl = (n) => (n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brl0 = (n) => (n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0, minimumFractionDigits: 0 });

function mesDeHoje() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function somaMes(mes, n) {
  let [y, m] = mes.split("-").map(Number);
  m += n;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, "0")}`;
}
function nomeMes(mes) {
  const [y, m] = mes.split("-");
  return `${MESES_NOME[Number(m) - 1]}/${y.slice(2)}`;
}
function diasEntre(a, b) {
  return Math.round((new Date(b + "T12:00") - new Date(a + "T12:00")) / 86400000);
}
function quem() {
  const e = state.user?.email || "";
  return e.split("@")[0];
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function valorPagoDe(c) {
  return c.valorPago ?? c.previsto ?? 0;
}
function situacao(c) {
  if (c.pago) return { cls: "pago", txt: "Pago" + (c.pagoPor ? ` · ${primeiroNome(c.pagoPor)}` : "") };
  const d = diasEntre(hojeISO(), c.venc);
  if (d < 0) return { cls: "atrasado", txt: `Atrasado ${-d} dia${d === -1 ? "" : "s"}` };
  if (d === 0) return { cls: "breve", txt: "Vence hoje" };
  if (d <= 5) return { cls: "breve", txt: `Vence em ${d} dia${d === 1 ? "" : "s"}` };
  return { cls: "avencer", txt: "A vencer" };
}

/* ---------- Login ---------- */

let modoCriar = false;
function ajustarModoLogin() {
  $("#login-confirma").hidden = !modoCriar;
  $("#login-confirma").required = modoCriar;
  $("#btn-entrar").textContent = modoCriar ? "Criar conta" : "Entrar";
  $("#btn-trocar-modo").textContent = modoCriar ? "Já tenho conta. Entrar" : "Não tenho conta. Criar conta";
  $("#btn-esqueci").hidden = modoCriar;
  $("#login-senha").autocomplete = modoCriar ? "new-password" : "current-password";
  $("#login-msg").textContent = "";
}
$("#btn-trocar-modo").addEventListener("click", () => { modoCriar = !modoCriar; ajustarModoLogin(); });

const ERROS_AUTH = {
  "auth/email-already-in-use": "Esse e-mail já tem conta. Toque em \"Entrar\".",
  "auth/invalid-email": "E-mail inválido.",
  "auth/weak-password": "A senha precisa ter pelo menos 6 caracteres.",
  "auth/invalid-credential": "E-mail ou senha incorretos.",
  "auth/wrong-password": "E-mail ou senha incorretos.",
  "auth/user-not-found": "Não existe conta com esse e-mail. Toque em \"Criar conta\".",
  "auth/too-many-requests": "Muitas tentativas. Espere alguns minutos.",
  "auth/network-request-failed": "Sem internet. Confira a conexão.",
};

$("#form-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("#login-msg");
  const email = $("#login-email").value.trim().toLowerCase();
  const senha = $("#login-senha").value;
  try {
    if (modoCriar) {
      if (senha !== $("#login-confirma").value) { msg.textContent = "As senhas não são iguais."; return; }
      msg.textContent = "Criando conta…";
      await createUserWithEmailAndPassword(auth, email, senha);
    } else {
      msg.textContent = "Entrando…";
      await signInWithEmailAndPassword(auth, email, senha);
    }
    msg.textContent = "";
  } catch (err) {
    msg.textContent = ERROS_AUTH[err.code] || "Não deu certo (" + err.code + "). Tente de novo.";
  }
});

$("#btn-esqueci").addEventListener("click", async () => {
  const email = $("#login-email").value.trim().toLowerCase();
  const msg = $("#login-msg");
  if (!email) { msg.textContent = "Digite seu e-mail acima e toque de novo em \"Esqueci a senha\"."; return; }
  try {
    await sendPasswordResetEmail(auth, email);
    msg.textContent = "Enviamos um e-mail para trocar a senha. Veja também o spam.";
  } catch (err) {
    msg.textContent = ERROS_AUTH[err.code] || "Não deu certo (" + err.code + ").";
  }
});


onAuthStateChanged(auth, (user) => { if (!new URLSearchParams(location.search).has("demo")) entrar(user); });

/* ---------- Casa (cada conta tem a sua; convidados entram na casa de quem convidou) ---------- */

state.casa = null;      // id da casa aberta
state.membros = [];
const C = (nome) => collection(db, "casas", state.casa, nome);
const D = (nome, id) => doc(db, "casas", state.casa, nome, id);

async function descobrirCasa(user, email) {
  const perfilRef = doc(db, "usuarios", user.uid);
  // 1) convite pendente para este e-mail? entra na casa de quem convidou
  try {
    const conv = await getDoc(doc(db, "convites", email));
    if (conv.exists()) {
      const casa = conv.data().casa;
      await setDoc(perfilRef, { casa, email });
      await deleteDoc(doc(db, "convites", email));
      return { casa, nova: false };
    }
  } catch (err) { console.warn("convite", err); }
  // 2) já tem casa?
  const perfil = await getDoc(perfilRef);
  if (perfil.exists() && perfil.data().casa) {
    try {
      const c = await getDoc(doc(db, "casas", perfil.data().casa));
      if (c.exists()) return { casa: perfil.data().casa, nova: false };
    } catch (err) { /* foi removido da casa: cria uma nova abaixo */ }
  }
  // 3) cria uma casa nova só desta pessoa
  const nova = doc(collection(db, "casas"));
  await setDoc(nova, { membros: [email], dono: email, criadaEm: new Date().toISOString() });
  await setDoc(perfilRef, { casa: nova.id, email });
  return { casa: nova.id, nova: true };
}

async function entrar(user) {
  state.unsub.forEach((u) => u());
  state.unsub = [];
  state.user = user;
  state.contas = [];
  state.entradas = [];
  $("#tela-login").hidden = !!user;
  $("#tela-app").hidden = !user;
  if (!user) { ajustarModoLogin(); return; }
  const email = (user.email || "").toLowerCase();
  let info;
  try {
    info = await descobrirCasa(user, email);
  } catch (err) {
    toast("Sem permissão no banco. Confira as regras do Firestore.");
    console.error(err);
    return;
  }
  state.casa = info.casa;
  if (info.nova) {
    try { await semearSePrimeira(); } catch (err) { console.warn("semente", err); }
  }
  state.unsub.push(onSnapshot(doc(db, "casas", state.casa), (snap) => {
    state.membros = snap.exists() ? (snap.data().membros || []) : [];
    render();
  }, () => {}));
  state.unsub.push(onSnapshot(C("contas"), (snap) => {
    state.contas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, (err) => toast("Erro ao ler as contas: " + err.code)));
  state.unsub.push(onSnapshot(C("entradas"), (snap) => {
    state.entradas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, (err) => toast("Erro ao ler as entradas: " + err.code)));
  render();
}

// Só a primeiríssima casa criada no app recebe as contas da planilha.
// Quem criar conta depois começa com a casa vazia.
async function semearSePrimeira() {
  const ref = doc(db, "config", "app");
  const snap = await getDoc(ref);
  if (snap.exists()) return;
  const batch = writeBatch(db);
  for (const c of contasIniciais()) batch.set(doc(C("contas")), c);
  for (const en of entradasIniciais()) batch.set(doc(C("entradas")), en);
  batch.set(ref, { semeadoEm: new Date().toISOString(), casa: state.casa });
  await batch.commit();
}

/* ---------- Navegação ---------- */

$("#mes-ant").addEventListener("click", () => { state.mes = somaMes(state.mes, -1); render(); });
$("#mes-prox").addEventListener("click", () => { state.mes = somaMes(state.mes, 1); render(); });
document.querySelectorAll("nav.menu [data-aba]").forEach((b) => b.addEventListener("click", () => {
  state.aba = b.dataset.aba;
  render();
  window.scrollTo(0, 0);
}));

/* ---------- Render ---------- */

function primeiroNome(email) {
  const n = (email || "").split("@")[0].split(/[._\-0-9]/)[0] || email || "";
  return n.charAt(0).toUpperCase() + n.slice(1);
}
function iconeDe(c) {
  const n = (c.nome || "").toLowerCase();
  if (n.includes("água") || n.includes("agua")) return "💧";
  if (n.includes("energia") || n.includes("luz")) return "⚡";
  if (n.includes("internet")) return "📶";
  return ICONE_CAT[c.cat] || "•";
}
function saudacao() {
  const h = new Date().getHours();
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

function totaisDoMes(mes) {
  const contas = state.contas.filter((c) => c.mes === mes);
  const entradas = state.entradas.filter((e) => e.mes === mes);
  const ent = entradas.reduce((s, e) => s + (e.previsto || 0), 0);
  const desp = contas.reduce((s, c) => s + (c.previsto || 0), 0);
  const pago = contas.filter((c) => c.pago).reduce((s, c) => s + valorPagoDe(c), 0);
  const falta = contas.filter((c) => !c.pago).reduce((s, c) => s + (c.previsto || 0), 0);
  return { contas, entradas, ent, desp, pago, falta, saldo: ent - desp };
}

function linhaConta(c) {
  const s = situacao(c);
  const dd = c.venc.slice(8);
  return `<li class="it ${s.cls}">
    <button class="ic" data-toggle="${c.id}" aria-label="${c.pago ? "Desmarcar pagamento" : "Marcar como pago"}">${c.pago ? "✓" : iconeDe(c)}</button>
    <button class="nm" data-edit="${c.id}"><b>${esc(c.nome)}</b><span>dia ${dd} · ${esc(c.cat)}</span></button>
    <button class="vl" data-edit="${c.id}">${brl(c.pago ? valorPagoDe(c) : c.previsto)}<span class="s-${s.cls}">${s.txt}</span></button>
  </li>`;
}
function linhaEntrada(e) {
  return `<li class="it ${e.recebido ? "pago" : "avencer"}">
    <button class="ic" data-toggle-ent="${e.id}" aria-label="${e.recebido ? "Desmarcar" : "Marcar como recebido"}">${e.recebido ? "✓" : "↓"}</button>
    <button class="nm" data-edit-ent="${e.id}"><b>${esc(e.fonte)}</b><span>${e.fixa ? "todo mês" : "neste mês"}</span></button>
    <button class="vl" data-edit-ent="${e.id}">${brl(e.recebido ? (e.valorRecebido ?? e.previsto) : e.previsto)}<span class="s-${e.recebido ? "pago" : "avencer"}">${e.recebido ? "Recebido" + (e.recebidoPor ? " · " + esc(e.recebidoPor) : "") : "Aguardando"}</span></button>
  </li>`;
}
function ligarLinhas(raiz) {
  raiz.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => alternarPago(b.dataset.toggle)));
  raiz.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => abrirConta(b.dataset.edit)));
  raiz.querySelectorAll("[data-toggle-ent]").forEach((b) => b.addEventListener("click", () => alternarRecebido(b.dataset.toggleEnt)));
  raiz.querySelectorAll("[data-edit-ent]").forEach((b) => b.addEventListener("click", () => abrirEntrada(b.dataset.editEnt)));
}

function render() {
  if (!state.user || !state.casa) return;
  const eu = (state.user.email || "").toLowerCase();
  const membros = state.membros.length ? state.membros : [eu];
  $("#avatares").innerHTML = membros.slice(0, 3).map((m) => `<span>${esc(primeiroNome(m).charAt(0))}</span>`).join("");
  $("#saudacao").textContent = saudacao();
  $("#nomes").textContent = membros.slice(0, 2).map(primeiroNome).join(" & ");
  $("#mes-nome").textContent = nomeMes(state.mes);
  document.querySelectorAll("nav.menu [data-aba]").forEach((b) => b.classList.toggle("on", b.dataset.aba === state.aba));
  $("#fab").hidden = state.aba === "casa";

  const main = $("#conteudo");
  if (state.aba === "inicio") main.innerHTML = telaInicio();
  else if (state.aba === "contas") main.innerHTML = telaContas();
  else if (state.aba === "resumo") main.innerHTML = telaResumo();
  else main.innerHTML = telaCasa();
  ligarLinhas(main);
  const vt = main.querySelector("#ver-todas");
  if (vt) vt.addEventListener("click", () => { state.aba = "contas"; state.sub = "contas"; render(); });
  main.querySelectorAll("[data-sub]").forEach((b) => b.addEventListener("click", () => { state.sub = b.dataset.sub; render(); }));
  const cap = main.querySelector("#btn-capturar");
  if (cap) cap.addEventListener("click", iniciarCaptura);
  const cp = main.querySelector("#btn-copiar");
  if (cp) cp.addEventListener("click", copiarFixas);
  if (state.aba === "casa") ligarCasa(main);
}

function heroHTML(t) {
  const pct = t.desp ? Math.min(100, Math.round((t.pago / t.desp) * 100)) : 0;
  const [, m] = state.mes.split("-");
  return `<section class="hero">
    <div class="rotulo">Sobra prevista em ${MESES_LONGO[Number(m) - 1]}</div>
    <h1 class="${t.saldo < 0 ? "neg" : ""}">${brl0(t.saldo)}</h1>
    <p>Entram ${brl0(t.ent)} · saem ${brl0(t.desp)}</p>
    <div class="trilho"><i style="width:${pct}%"></i></div>
    <div class="minis"><span>${pct}% das contas pagas</span><span>falta ${brl0(t.falta)}</span></div>
  </section>`;
}

function telaInicio() {
  const t = totaisDoMes(state.mes);
  const hoje = hojeISO();
  const ehMesAtual = state.mes === mesDeHoje();
  let lista, titulo;
  if (ehMesAtual) {
    titulo = "Esta semana";
    lista = state.contas.filter((c) => !c.pago && c.mes <= state.mes && diasEntre(hoje, c.venc) <= 7);
  } else {
    titulo = "A pagar no mês";
    lista = t.contas.filter((c) => !c.pago);
  }
  lista.sort((a, b) => a.venc.localeCompare(b.venc) || a.nome.localeCompare(b.nome));
  const corpo = lista.length
    ? `<ul class="lista">${lista.slice(0, 8).map(linhaConta).join("")}</ul>`
    : `<div class="vazio"><p>${t.contas.length ? "Nada vencendo por agora. Tudo em dia ✓" : "Nenhuma conta neste mês."}</p></div>`;
  return heroHTML(t) + `<div class="sec"><h2>${titulo}</h2><button id="ver-todas">ver todas</button></div>` + corpo + CARD_CAPTURA;
}

const CARD_CAPTURA = `<button class="cap" id="btn-capturar">
  <span class="cap-ic">📷</span>
  <span class="cap-tx"><b>Capturar comprovante</b><span>Foto ou print: o app lê e preenche pra você</span></span>
</button>`;

/* ---------- Captura de comprovante ---------- */

function iniciarCaptura() {
  const inp = $("#arquivo-captura");
  inp.value = "";
  inp.click();
}

$("#arquivo-captura").addEventListener("change", async (e) => {
  const arq = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!arq) return;
  const tela = $("#captura");
  tela.hidden = false;
  const progredir = (msg, p) => { $("#captura-msg").textContent = msg; $("#captura-barra").style.width = Math.round(p * 100) + "%"; };
  progredir("Preparando a imagem…", 0.02);
  try {
    const { dados } = await lerComprovante(arq, progredir);
    tela.hidden = true;
    folha.hidden = true;
    abrirConta(null, dados);
    if (dados.valor == null) toast("Não encontrei o valor. Confira e preencha.");
    else toast("Confira os dados lidos e toque em Salvar.");
  } catch (err) {
    tela.hidden = true;
    toast(err.message || "Não consegui ler esse comprovante.");
  }
});

function telaContas() {
  const t = totaisDoMes(state.mes);
  const seg = `<div class="seg"><button data-sub="contas" class="${state.sub === "contas" ? "on" : ""}">Contas · ${brl0(t.desp)}</button><button data-sub="entradas" class="${state.sub === "entradas" ? "on" : ""}">Entradas · ${brl0(t.ent)}</button></div>`;
  if (state.sub === "entradas") {
    const ents = t.entradas.sort((a, b) => a.fonte.localeCompare(b.fonte));
    return seg + (ents.length ? `<ul class="lista">${ents.map(linhaEntrada).join("")}</ul>` : vazioMes("entradas"));
  }
  const contas = t.contas.sort((a, b) => a.venc.localeCompare(b.venc) || a.nome.localeCompare(b.nome));
  return seg + (contas.length ? `<ul class="lista">${contas.map(linhaConta).join("")}</ul>` : vazioMes("contas"));
}

function vazioMes(tipo) {
  const ant = somaMes(state.mes, -1);
  const temAnt = (tipo === "contas" ? state.contas : state.entradas).some((x) => x.mes === ant && x.fixa);
  return `<div class="vazio">
    <p>Nenhuma ${tipo === "contas" ? "conta" : "entrada"} em ${nomeMes(state.mes)}.</p>
    ${temAnt ? `<button class="btn-linha" id="btn-copiar">Copiar as fixas de ${nomeMes(ant)}</button>` : ""}
    <p class="dica" style="margin-top:14px">Ou toque em + para lançar.</p>
  </div>`;
}

async function copiarFixas() {
  const ant = somaMes(state.mes, -1);
  const batch = writeBatch(db);
  let n = 0;
  for (const c of state.contas.filter((x) => x.mes === ant && x.fixa)) {
    batch.set(doc(C("contas")), {
      mes: state.mes, venc: `${state.mes}-${c.venc.slice(8)}`, nome: c.nome, cat: c.cat, previsto: c.previsto,
      fixa: true, pago: false, valorPago: null, pagoPor: null, obs: "",
    });
    n++;
  }
  for (const e of state.entradas.filter((x) => x.mes === ant && x.fixa)) {
    if (state.entradas.some((x) => x.mes === state.mes && x.fonte === e.fonte)) continue;
    batch.set(doc(C("entradas")), {
      mes: state.mes, fonte: e.fonte, previsto: e.previsto, fixa: true, recebido: false, valorRecebido: null, recebidoPor: null,
    });
    n++;
  }
  await batch.commit();
  toast(`${n} lançamentos criados em ${nomeMes(state.mes)}`);
}

function telaResumo() {
  const t = totaisDoMes(state.mes);
  const porCat = {};
  for (const c of t.contas) porCat[c.cat] = (porCat[c.cat] || 0) + (c.previsto || 0);
  const linhas = Object.entries(porCat).sort((a, b) => b[1] - a[1]);
  const max = linhas.length ? linhas[0][1] : 1;
  const meses = [...new Set([...state.contas, ...state.entradas].map((x) => x.mes))].sort().filter((m) => m <= state.mes);
  let acum = 0;
  const hist = meses.map((m) => {
    const x = totaisDoMes(m);
    acum += x.saldo;
    return { m, saldo: x.saldo, acum };
  });
  return heroHTML(t) +
    `<div class="sec"><h2>Para onde vai</h2></div>` +
    (linhas.map(([cat, v]) => `<div class="cat"><div class="cat-top"><span>${ICONE_CAT[cat] || "•"}&nbsp; ${esc(cat)}</span><span>${brl(v)}</span></div><div class="cat-barra"><i style="width:${Math.max(2, (v / max) * 100)}%"></i></div></div>`).join("") || `<p class="dica">Sem contas neste mês.</p>`) +
    `<div class="sec"><h2>Mês a mês</h2></div>
     <table class="hist"><thead><tr><th>Mês</th><th>Sobra</th><th>Acumulado</th></tr></thead><tbody>
     ${hist.map((h) => `<tr><td>${nomeMes(h.m)}</td><td class="${h.saldo < 0 ? "neg" : ""}">${brl0(h.saldo)}</td><td class="${h.acum < 0 ? "neg" : ""}">${brl0(h.acum)}</td></tr>`).join("")}
     </tbody></table>`;
}

/* ---------- Casa: pessoas e convites ---------- */

function telaCasa() {
  const eu = (state.user?.email || "").toLowerCase();
  return `<div class="sec"><h2>Pessoas desta casa</h2></div>
    <p class="dica">Quem está aqui vê e altera as mesmas contas.</p>
    ${state.membros.map((m) => `<div class="pessoa"><span>${esc(m)}${m === eu ? " <small>(você)</small>" : ""}</span>${m === eu ? "" : `<button class="remover" data-email="${esc(m)}">Remover</button>`}</div>`).join("")}
    <form class="convite" id="form-convite">
      <input class="campo" id="convite-email" type="email" placeholder="Convidar pelo e-mail">
      <button type="submit" class="btn-preto">Convidar</button>
    </form>
    <p class="dica">Depois de convidar, a pessoa instala o app e entra (ou cria a conta) com esse mesmo e-mail.</p>
    <button class="sair" id="btn-sair">Sair da conta</button>
    <p class="versao-tag"><span class="ponto"></span>${TEXTO_VERSAO}</p>`;
}

function ligarCasa(raiz) {
  raiz.querySelector("#btn-sair").addEventListener("click", () => signOut(auth));
  raiz.querySelectorAll(".remover").forEach((b) => b.addEventListener("click", async () => {
    if (!b.dataset.ok) { b.dataset.ok = "1"; b.textContent = "Confirmar"; return; }
    const em = b.dataset.email;
    await updateDoc(doc(db, "casas", state.casa), { membros: arrayRemove(em) });
    try { await deleteDoc(doc(db, "convites", em)); } catch (err) { /* sem convite pendente */ }
    toast(`${em} removido`);
  }));
  raiz.querySelector("#form-convite").addEventListener("submit", async (e) => {
    e.preventDefault();
    const em = raiz.querySelector("#convite-email").value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return toast("Digite um e-mail válido.");
    if (state.membros.includes(em)) return toast("Essa pessoa já está na casa.");
    try {
      await updateDoc(doc(db, "casas", state.casa), { membros: arrayUnion(em) });
      await setDoc(doc(db, "convites", em), { casa: state.casa, por: quem(), em: new Date().toISOString() });
      toast(`Pronto! ${em} já pode entrar no app.`);
    } catch (err) {
      toast("Não foi possível convidar: " + (err.code || err.message));
    }
  });
}

/* ---------- Ações ---------- */

async function alternarPago(id) {
  const c = state.contas.find((x) => x.id === id);
  if (!c) return;
  if (c.pago) {
    await updateDoc(D("contas", id), { pago: false, valorPago: null, pagoPor: null, pagoEm: null });
  } else {
    await updateDoc(D("contas", id), { pago: true, valorPago: c.valorPago ?? c.previsto, pagoPor: quem(), pagoEm: new Date().toISOString() });
    toast(`${c.nome} marcado como pago`);
  }
}

async function alternarRecebido(id) {
  const e = state.entradas.find((x) => x.id === id);
  if (!e) return;
  if (e.recebido) {
    await updateDoc(D("entradas", id), { recebido: false, valorRecebido: null, recebidoPor: null });
  } else {
    await updateDoc(D("entradas", id), { recebido: true, valorRecebido: e.previsto, recebidoPor: quem() });
  }
}

/* ---------- Formulário (folha inferior) ---------- */

const folha = $("#folha");
let editando = null; // { tipo, id }

function numero(v) {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}
function fmtNum(n) {
  return n == null ? "" : n.toFixed(2).replace(".", ",");
}

$("#f-cat").innerHTML = CATEGORIAS.map((c) => `<option>${c}</option>`).join("");

function abrirConta(id, lido = null) {
  const c = id ? state.contas.find((x) => x.id === id) : null;
  editando = { tipo: "conta", id: c?.id || null };
  $("#folha-titulo").textContent = c ? "Editar conta" : "Nova conta";
  $("#campos-conta").hidden = false;
  $("#campos-entrada").hidden = true;
  $("#f-nome").value = c?.nome || "";
  $("#f-cat").value = c?.cat || "Outros";
  $("#f-valor").value = fmtNum(c?.previsto ?? null);
  $("#f-venc").value = c?.venc || `${state.mes}-${hojeISO().slice(8)}`;
  $("#f-pago").checked = !!c?.pago;
  $("#f-valorpago").value = fmtNum(c?.valorPago ?? null);
  $("#f-fixa").checked = c ? !!c.fixa : false;
  $("#f-obs").value = c?.obs || "";
  $("#f-todos").checked = false;
  $("#linha-todos").hidden = !c;
  $("#btn-excluir").hidden = !c;
  $("#btn-excluir").dataset.confirmar = "";
  $("#btn-excluir").textContent = "Excluir";
  $("#btn-ler").hidden = !!c || !!lido;
  if (lido) {
    $("#folha-titulo").textContent = "Comprovante lido";
    $("#f-nome").value = lido.nome || "";
    $("#f-cat").value = CATEGORIAS.includes(lido.cat) ? lido.cat : "Outros";
    $("#f-valor").value = fmtNum(lido.valor ?? null);
    if (lido.data) $("#f-venc").value = lido.data;
    $("#f-pago").checked = true; // comprovante = já foi pago
    $("#f-obs").value = ["Lido do comprovante", lido.forma, lido.parcelas].filter(Boolean).join(" · ");
  }
  folha.hidden = false;
  if (!lido) setTimeout(() => $("#f-nome").focus(), 50);
}

function abrirEntrada(id) {
  const e = id ? state.entradas.find((x) => x.id === id) : null;
  editando = { tipo: "entrada", id: e?.id || null };
  $("#folha-titulo").textContent = e ? "Editar entrada" : "Nova entrada";
  $("#campos-conta").hidden = true;
  $("#campos-entrada").hidden = false;
  $("#e-fonte").value = e?.fonte || "";
  $("#e-valor").value = fmtNum(e?.previsto ?? null);
  $("#e-recebido").checked = !!e?.recebido;
  $("#e-valorrec").value = fmtNum(e?.valorRecebido ?? null);
  $("#e-fixa").checked = e ? !!e.fixa : false;
  $("#btn-excluir").hidden = !e;
  $("#btn-excluir").dataset.confirmar = "";
  $("#btn-excluir").textContent = "Excluir";
  folha.hidden = false;
}

$("#fab").addEventListener("click", () => (state.aba === "contas" && state.sub === "entradas" ? abrirEntrada(null) : abrirConta(null)));
$("#btn-cancelar").addEventListener("click", () => { folha.hidden = true; });
$("#btn-ler").addEventListener("click", iniciarCaptura);
folha.addEventListener("click", (e) => { if (e.target === folha) folha.hidden = true; });

$("#form-item").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    if (editando.tipo === "conta") {
      const venc = $("#f-venc").value;
      const previsto = numero($("#f-valor").value);
      if (!$("#f-nome").value.trim() || previsto == null || !venc) return toast("Preencha nome, valor e vencimento.");
      const pago = $("#f-pago").checked;
      const antigo = editando.id ? state.contas.find((x) => x.id === editando.id) : null;
      const dados = {
        nome: $("#f-nome").value.trim(), cat: $("#f-cat").value, previsto, venc, mes: venc.slice(0, 7),
        fixa: $("#f-fixa").checked, obs: $("#f-obs").value.trim(), pago,
        valorPago: pago ? (numero($("#f-valorpago").value) ?? previsto) : null,
        pagoPor: pago ? (antigo?.pago ? antigo.pagoPor : quem()) : null,
      };
      if (editando.id) await updateDoc(D("contas", editando.id), dados);
      else await addDoc(C("contas"), dados);
      // aplica dia e valor também nos meses seguintes da mesma conta
      if (antigo && $("#f-todos").checked) {
        const dia = venc.slice(8);
        const seguintes = state.contas.filter((x) => x.id !== antigo.id && x.nome === antigo.nome && x.mes > dados.mes);
        if (seguintes.length) {
          const batch = writeBatch(db);
          for (const x of seguintes) batch.update(D("contas", x.id), { venc: `${x.mes}-${dia}`, previsto, nome: dados.nome, cat: dados.cat });
          await batch.commit();
          toast(`Atualizado também em ${seguintes.length} meses seguintes`);
        }
      }
    } else {
      const previsto = numero($("#e-valor").value);
      if (!$("#e-fonte").value.trim() || previsto == null) return toast("Preencha a fonte e o valor.");
      const recebido = $("#e-recebido").checked;
      const antigo = editando.id ? state.entradas.find((x) => x.id === editando.id) : null;
      const dados = {
        fonte: $("#e-fonte").value.trim(), previsto, mes: antigo?.mes || state.mes, fixa: $("#e-fixa").checked, recebido,
        valorRecebido: recebido ? (numero($("#e-valorrec").value) ?? previsto) : null,
        recebidoPor: recebido ? (antigo?.recebido ? antigo.recebidoPor : quem()) : null,
      };
      if (editando.id) await updateDoc(D("entradas", editando.id), dados);
      else await addDoc(C("entradas"), dados);
    }
    folha.hidden = true;
    toast("Salvo");
  } catch (err) {
    toast("Não foi possível salvar: " + (err.code || err.message));
  }
});

$("#btn-excluir").addEventListener("click", async (ev) => {
  const b = ev.currentTarget;
  if (!b.dataset.confirmar) {
    b.dataset.confirmar = "1";
    b.textContent = "Toque de novo para excluir";
    return;
  }
  const col = editando.tipo === "conta" ? "contas" : "entradas";
  await deleteDoc(D(col, editando.id));
  folha.hidden = true;
  toast("Excluído");
});

/* ---------- Toast ---------- */

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// atualiza "vence em X dias" quando o app volta para a frente
// Prévia com dados de exemplo (abre com ?demo no endereço). Não toca no Firebase.
if (new URLSearchParams(location.search).has("demo")) {
  const m = mesDeHoje();
  const d = (dia) => `${m}-${String(dia).padStart(2, "0")}`;
  const hj = Number(hojeISO().slice(8));
  state.user = { email: "ana@exemplo.com" };
  state.casa = "demo";
  state.membros = ["ana@exemplo.com", "bruno@exemplo.com"];
  state.contas = [
    { id: "1", mes: m, venc: d(Math.max(1, hj - 3)), nome: "Seguro do carro", cat: "Carro", previsto: 283.91, pago: false },
    { id: "2", mes: m, venc: d(hj), nome: "Água", cat: "Casa", previsto: 150, pago: false },
    { id: "3", mes: m, venc: d(Math.min(28, hj + 2)), nome: "Energia Elétrica", cat: "Casa", previsto: 210, pago: true, pagoPor: "bruno" },
    { id: "4", mes: m, venc: d(Math.min(28, hj + 4)), nome: "Internet", cat: "Casa", previsto: 100, pago: false },
    { id: "5", mes: m, venc: d(Math.min(28, hj + 12)), nome: "Cartão de crédito", cat: "Cartões e lojas", previsto: 1890.4, pago: false },
    { id: "6", mes: m, venc: d(Math.max(1, hj - 10)), nome: "Financiamento", cat: "Carro", previsto: 1725, pago: true, pagoPor: "ana" },
  ];
  state.entradas = [{ id: "e1", mes: m, fonte: "Salário Ana", previsto: 6500, fixa: true }, { id: "e2", mes: m, fonte: "Salário Bruno", previsto: 3265, fixa: true }];
  $("#tela-login").hidden = true;
  $("#tela-app").hidden = false;
  const aba = new URLSearchParams(location.search).get("demo");
  if (["inicio", "contas", "resumo", "casa"].includes(aba)) state.aba = aba;
  render();
}

document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });
