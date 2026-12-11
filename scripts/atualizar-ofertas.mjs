import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const APP_ID = process.env.SHOPEE_APP_ID?.trim();
const SECRET = process.env.SHOPEE_SECRET?.trim();
const ENDPOINT = 'https://open-api.affiliate.shopee.com.br/graphql';

// Termos voltados para donos de assistência técnica e balcão PDV
const BUSCAS = [
  { id: 'imp-termica-80mm', keyword: 'impressora termica nao fiscal 80mm usb', tag: 'Equipamento' },
  { id: 'leitor-barras', keyword: 'leitor codigo de barras usb', tag: 'Automação PDV' },
  { id: 'bobina-termica', keyword: 'bobina termica 80mm caixa', tag: 'Insumos' },
  { id: 'estacao-solda', keyword: 'estacao de solda retrabalho bancada', tag: 'Bancada' },
  { id: 'kit-chaves', keyword: 'kit chaves precisao manutencao celular', tag: 'Ferramentas' },
  { id: 'pasta-termica', keyword: 'pasta termica alta performance computador', tag: 'Insumos' }
];

const QUERY = `
  query ($keyword: String, $limit: Int, $page: Int, $sortType: Int) {
    productOfferV2(keyword: $keyword, listType: 0, sortType: $sortType, page: $page, limit: $limit) {
      nodes {
        itemId
        productName
        imageUrl
        priceMin
        sales
        ratingStar
        offerLink
      }
    }
  }
`;

function formatarPreco(valor) {
  const num = Number(valor);
  if (!Number.isFinite(num) || num <= 0) return '';
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function encurtarTitulo(texto, max = 68) {
  const limpo = String(texto || '').replace(/\s+/g, ' ').trim();
  return limpo.length > max ? `${limpo.slice(0, max - 1).trim()}…` : limpo;
}

async function consultarShopee(keyword) {
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({
    query: QUERY,
    variables: { keyword, limit: 10, page: 1, sortType: 2 } // sortType 2 = mais vendidos
  });

  const assinatura = crypto
    .createHash('sha256')
    .update(`${APP_ID}${timestamp}${payload}${SECRET}`)
    .digest('hex');

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `SHA256 Credential=${APP_ID}, Timestamp=${timestamp}, Signature=${assinatura}`
    },
    body: payload
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao consultar "${keyword}"`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`Erro GraphQL (${keyword}): ${JSON.stringify(json.errors)}`);
  }

  return json?.data?.productOfferV2?.nodes || [];
}

function escolherMelhorProduto(nodes, usados) {
  const validos = nodes.filter((n) => {
    const temLinks =
      typeof n.offerLink === 'string' &&
      n.offerLink.startsWith('https://') &&
      typeof n.imageUrl === 'string' &&
      n.imageUrl.startsWith('https://');
    const nota = Number(n.ratingStar || 0);
    return temLinks && !usados.has(n.itemId) && (nota === 0 || nota >= 4.5);
  });

  if (validos.length === 0) return null;
  validos.sort((a, b) => Number(b.sales || 0) - Number(a.sales || 0));
  return validos[0];
}

function carregarOfertasFixas() {
  const fixasPath = path.resolve('ofertas-fixas.json');
  if (!fs.existsSync(fixasPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(fixasPath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function main() {
  if (!APP_ID || !SECRET) {
    throw new Error('Defina SHOPEE_APP_ID e SHOPEE_SECRET nos Secrets do GitHub.');
  }

  const usadas = new Set();
  const ofertasShopee = [];

  for (const busca of BUSCAS) {
    try {
      const nodes = await consultarShopee(busca.keyword);
      const melhor = escolherMelhorProduto(nodes, usadas);
      if (!melhor) {
        console.warn(`Nenhum produto elegível encontrado para "${busca.keyword}".`);
        continue;
      }

      usadas.add(melhor.itemId);
      const preco = formatarPreco(melhor.priceMin);
      const nota = Number(melhor.ratingStar || 0);
      const partes = [];
      if (preco) partes.push(`A partir de ${preco}`);
      if (nota >= 4.5) partes.push(`Avaliação ${nota.toFixed(1)}★ na Shopee`);
      if (partes.length === 0) partes.push('Oferta selecionada para assistência técnica');

      ofertasShopee.push({
        id: `${busca.id}-${melhor.itemId}`,
        titulo: encurtarTitulo(melhor.productName),
        destaque: partes.join(' • '),
        tag: busca.tag,
        imagem_url: melhor.imageUrl,
        link_url: melhor.offerLink,
        botao: 'Ver Oferta'
      });
    } catch (err) {
      console.error(`Falha na busca "${busca.keyword}":`, err.message);
    }
  }

  const ofertasFinais = [...carregarOfertasFixas(), ...ofertasShopee];

  if (ofertasFinais.length === 0) {
    throw new Error('Nenhuma oferta obtida; mantendo o ofertas.json anterior sem sobrescrever.');
  }

  fs.writeFileSync('ofertas.json', `${JSON.stringify(ofertasFinais, null, 2)}\n`, 'utf8');
  console.log(`ofertas.json atualizado com ${ofertasFinais.length} ofertas.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
