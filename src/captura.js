// Captura de comprovante: lê o texto da imagem no próprio celular (Tesseract, gratuito)
// e tenta entender valor, data, estabelecimento, forma de pagamento e categoria.
// A imagem nunca sai do aparelho e é descartada depois da leitura.

let tesseractPronto = null;
function carregarTesseract() {
  if (window.Tesseract) return Promise.resolve();
  if (!tesseractPronto) {
    tesseractPronto = new Promise((ok, erro) => {
      const s = document.createElement("script");
      s.src = "ocr/tesseract.min.js";
      s.onload = ok;
      s.onerror = () => { tesseractPronto = null; erro(new Error("Não foi possível carregar o leitor. Confira a internet na primeira vez.")); };
      document.head.appendChild(s);
    });
  }
  return tesseractPronto;
}

// Reduz e passa para tons de cinza: lê mais rápido e com menos erro.
async function prepararImagem(arquivo) {
  const url = URL.createObjectURL(arquivo);
  try {
    const img = await new Promise((ok, erro) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => erro(new Error("Não consegui abrir essa imagem."));
      i.src = url;
    });
    const max = 1800;
    const escala = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * escala);
    c.height = Math.round(img.height * escala);
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    const p = d.data;
    for (let k = 0; k < p.length; k += 4) {
      const g = 0.299 * p[k] + 0.587 * p[k + 1] + 0.114 * p[k + 2];
      const v = g > 200 ? 255 : g < 60 ? 0 : g; // realça o contraste
      p[k] = p[k + 1] = p[k + 2] = v;
    }
    ctx.putImageData(d, 0, 0);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function lerComprovante(arquivo, aoProgredir = () => {}) {
  aoProgredir("Preparando a imagem…", 0.05);
  const canvas = await prepararImagem(arquivo);
  aoProgredir("Carregando o leitor…", 0.15);
  await carregarTesseract();
  const worker = await window.Tesseract.createWorker("por", 1, {
    workerPath: "ocr/worker.min.js",
    corePath: "ocr/",
    langPath: "ocr/lang",
    gzip: true,
    logger: (m) => {
      if (m.status === "recognizing text") aoProgredir("Lendo o comprovante…", 0.3 + 0.7 * (m.progress || 0));
    },
  });
  try {
    const { data } = await worker.recognize(canvas);
    return { texto: data.text || "", dados: interpretar(data.text || "") };
  } finally {
    await worker.terminate();
  }
}

/* ---------- Interpretação do texto ---------- */

const MESES = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

function semAcento(s) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// "1.234,56" → 1234.56
function numeroBR(s) {
  const limpo = s.replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  const n = Number(limpo);
  return Number.isFinite(n) ? n : null;
}

const RE_VALOR = /(?:R\s?\$|RS|R\$)?\s*(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+,\d{2})/gi;

function acharValor(linhas) {
  const chaves = /(valor\s*(total|pago|da\s*compra|do\s*pagamento|transferido|a\s*pagar)?|total(\s*a\s*pagar|\s*pago)?|pagamento|pago)/i;
  // 1) número na mesma linha (ou na seguinte) de uma palavra-chave
  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i];
    if (!chaves.test(semAcento(l)) || /troco|desconto|tarifa|saldo|limite/i.test(semAcento(l))) continue;
    for (const alvo of [l, linhas[i + 1] || ""]) {
      const m = [...alvo.matchAll(RE_VALOR)].map((x) => numeroBR(x[1])).filter((v) => v && v > 0);
      if (m.length) return Math.max(...m);
    }
  }
  // 2) senão, o maior valor com "R$" no texto
  const comRS = linhas.flatMap((l) => [...l.matchAll(/R\s?\$\s*(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+,\d{2})/gi)].map((x) => numeroBR(x[1])));
  const validos = comRS.filter((v) => v && v > 0);
  if (validos.length) return Math.max(...validos);
  // 3) senão, o maior número com centavos
  const todos = linhas.flatMap((l) => [...l.matchAll(RE_VALOR)].map((x) => numeroBR(x[1]))).filter((v) => v && v > 0);
  return todos.length ? Math.max(...todos) : null;
}

function acharData(texto) {
  const t = semAcento(texto.toLowerCase());
  let m = t.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\b/);
  if (m) {
    let [, d, mes, a] = m.map(Number);
    if (a < 100) a += 2000;
    if (mes >= 1 && mes <= 12 && d >= 1 && d <= 31) return `${a}-${String(mes).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  m = t.match(/\b(\d{1,2})\s*(?:de\s*)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?\s*(?:de\s*)?(\d{4})?/);
  if (m) {
    const d = Number(m[1]);
    const mes = MESES[m[2]];
    const a = m[3] ? Number(m[3]) : new Date().getFullYear();
    if (d >= 1 && d <= 31) return `${a}-${String(mes).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  return null;
}

function acharForma(texto) {
  const t = semAcento(texto.toLowerCase());
  let forma = null;
  if (/\bpix\b/.test(t)) forma = "Pix";
  else if (/credito/.test(t)) forma = "Crédito";
  else if (/debito/.test(t)) forma = "Débito";
  else if (/boleto|codigo de barras|linha digitavel/.test(t)) forma = "Boleto";
  else if (/dinheiro/.test(t)) forma = "Dinheiro";
  let parcelas = null;
  const p = t.match(/parcela\s*(\d{1,2})\s*(?:de|\/)\s*(\d{1,2})/) || t.match(/\b(\d{1,2})\s*x\s*(?:de\s*)?r?\$?\s*\d/);
  if (p) parcelas = p[2] ? `${p[1]}/${p[2]}` : `${p[1]}x`;
  return { forma, parcelas };
}

const IGNORAR = /comprovante|transfer|pagamento|valor|data|hora|autentica|cpf|cnpj|agencia|conta|banco|instituicao|chave|codigo|via|cliente|recibo|nsu|aut\b|terminal|cupom|documento|r\$|total|credito|debito|pix|^\W*$/i;

function acharEstabelecimento(linhas) {
  // Pix e transferências: o nome costuma vir depois de "para", "destino", "recebedor", "favorecido"
  for (let i = 0; i < linhas.length; i++) {
    const l = semAcento(linhas[i].toLowerCase());
    const m = l.match(/^(para|destino|destinatario|recebedor|favorecido|quem recebeu|beneficiario|estabelecimento|loja)\s*:?\s*(.*)$/);
    if (m) {
      const resto = linhas[i].slice(linhas[i].length - m[2].length).trim();
      if (resto.length >= 3 && !/^\d/.test(resto)) return limparNome(resto);
      const prox = (linhas[i + 1] || "").trim();
      if (prox.length >= 3 && !IGNORAR.test(semAcento(prox))) return limparNome(prox);
    }
  }
  // Nota e maquininha: a primeira linha "de nome" do topo
  for (const l of linhas.slice(0, 8)) {
    const s = l.trim();
    const letras = (s.match(/[a-zA-ZÀ-ú]/g) || []).length;
    if (letras >= 4 && letras / s.length > 0.6 && !IGNORAR.test(semAcento(s))) return limparNome(s);
  }
  return null;
}

function limparNome(s) {
  const t = s.replace(/[^\p{L}\p{N}&.\- ]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  // "SUPERMERCADO ANGELONI" → "Supermercado Angeloni"
  return t.toLowerCase().replace(/(^|\s)\p{L}/gu, (x) => x.toUpperCase());
}

const CATEGORIAS = [
  ["Mercado", /mercado|supermerc|atacad|assai|carrefour|angeloni|giassi|komprao|fort|hortifruti|padaria|acougue|sacolao/],
  ["Carro", /posto|combust|gasolina|etanol|diesel|shell|ipiranga|petrobras|br mania|estacionamento|pedagio|oficina|auto ?pe|lava ?car/],
  ["Saúde", /farmacia|drogaria|droga|raia|pague menos|panvel|sao joao|clinica|laborat|hospital|odonto|medic/],
  ["Pets", /pet|racao|veterin|agropec|cobasi|petz/],
  ["Casa", /energia|celesc|copel|cemig|enel|agua|saneamento|casan|sanepar|internet|vivo|claro|tim\b|oi\b|net\b|gas\b|aluguel|condominio|leroy|havan|magazine|casas bahia/],
  ["Cartões e lojas", /fatura|cartao|nubank|itau|bradesco|santander|inter\b|c6|pernambucanas|renner|riachuelo|shopee|mercado ?livre|amazon/],
  ["Impostos", /das\b|simples nacional|ipva|iptu|receita federal|darf|detran|licenciamento/],
];

function acharCategoria(texto, nome, forma) {
  const n = semAcento((nome || "").toLowerCase());
  for (const [cat, re] of CATEGORIAS) if (n && re.test(n)) return cat;
  const t = semAcento(texto.toLowerCase());
  for (const [cat, re] of CATEGORIAS) {
    if (forma === "Pix" && cat === "Cartões e lojas") continue; // nome do banco no comprovante não diz o que foi pago
    if (re.test(t)) return cat;
  }
  return "Outros";
}

export function interpretar(texto) {
  const linhas = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const valor = acharValor(linhas);
  const data = acharData(texto);
  const { forma, parcelas } = acharForma(texto);
  const nome = acharEstabelecimento(linhas);
  const cat = acharCategoria(texto, nome, forma);
  return { valor, data, forma, parcelas, nome, cat };
}
