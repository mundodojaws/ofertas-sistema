import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const APP_ID = process.env.SHOPEE_APP_ID?.trim();
const SECRET = process.env.SHOPEE_SECRET?.trim();
const ENDPOINT = 'https://open-api.affiliate.shopee.com.br/graphql';

// Mix de categorias gerais + bancada (total: até 9 ofertas rotativas por dia)
const CATEGORIAS = [
  {
    id: 'celulares',
    tag: 'Celulares',
    productCatId: 100013, // Celulares e Dispositivos
    fallbackKeywords: ['smartphone', 'celular', 'power bank', 'carregador turbo'],
    precoMin: 50,
    quantidade: 2
  },
  {
    id: 'eletronicos',
    tag: 'Eletrônicos',
    productCatId: 100535, // Áudio e Eletrônicos
    fallbackKeywords: ['fone bluetooth', 'caixa de som bluetooth', 'smartwatch', 'tv box'],
    precoMin: 40,
    quantidade: 2
  },
  {
    id: 'informatica',
    tag: 'Informática',
    productCatId: 100644, // Computadores e Acessórios
    fallbackKeywords: ['ssd', 'teclado mecanico', 'mouse gamer', 'roteador wifi'],
    precoMin: 45,
    quantidade: 2
  },
  {
    id: 'games',
    tag: 'Games',
    productCatId: 100634, // Consoles e Videogames
    fallbackKeywords: ['controle sem fio', 'headset gamer', 'videogame retro'],
    precoMin: 45,
    quantidade: 1
  },
  {
    id: 'bancada-pdv',
    tag: 'Bancada & PDV',
    productCatId: null, // Mantém itens técnicos relevantes no rodízio
    fallbackKeywords: [
      'impressora termica 80mm',
      'leitor codigo barras',
      'bobina termica 80mm',
      'estacao de solda',
      'kit chaves precisao',
      'pasta termica'
    ],
    precoMin: 20,
    quantidade: 2
  }
];

const QUERY_POR_CATEGORIA = `
  query ($productCatId: Int, $limit: Int, $page: Int, $sortType: Int) {
    productOfferV2(productCatId: $productCatId, listType: 0, sortType: $sortType, page: $page, limit: $limit) {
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

const QUERY_POR_KEYWORD = `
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

function encurtarTitulo(texto, max = 66) {
  const limpo = String(texto || '').replace(/\s+/g, ' ').trim();
  return limpo.length > max ? `${limpo.slice(0, max - 3).trim()}...` : limpo;
}

function embaralhar(lista) {
  const copia = [...lista];
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}

async function chamarShopee(query, variables) {
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({ query, variables });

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
    throw new Error(`HTTP ${res.status}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL: ${JSON.stringify(json.errors)}`);
  }

  return json?.data?.productOfferV2?.nodes || [];
}

function filtrarElegiveis(nodes, usados, precoMin) {
  return nodes
    .filter((n) => {
      const temLinks =
        typeof n.offerLink === 'string' &&
        n.offerLink.startsWith('https://') &&
        typeof n.imageUrl === 'string' &&
        n.imageUrl.startsWith('https://');
      const preco = Number(n.priceMin || 0);
      const nota = Number(n.ratingStar || 0);
      return (
        temLinks &&
        !usados.has(n.itemId) &&
        preco >= precoMin &&
        (nota === 0 || nota >= 4.6)
      );
    })
    .sort((a, b) => Number(b.sales || 0) - Number(a.sales || 0));
}

function montarCard(categoria, produto) {
  const preco = formatarPreco(produto.priceMin);
  const nota = Number(produto.ratingStar || 0);
  const partes = [];
  if (preco) partes.push(`A partir de ${preco}`);
  if (nota >= 4.6) partes.push(`Avaliação ${nota.toFixed(1)}★ na Shopee`);
  if (partes.length === 0) partes.push('Oferta em destaque na Shopee');

  return {
    id: `${categoria.id}-${produto.itemId}`,
    titulo: encurtarTitulo(produto.productName),
    destaque: partes.join(' • '),
    tag: categoria.tag,
    imagem_url: produto.imageUrl,
    link_url: produto.offerLink,
    botao: 'Ver Oferta'
  };
}

async function coletarCategoria(categoria, usados) {
  const escolhidos = [];

  // 1) Tenta buscar pela categoria oficial da Shopee (productCatId)
  if (categoria.productCatId) {
    try {
      const nodes = await chamarShopee(QUERY_POR_CATEGORIA, {
        productCatId: categoria.productCatId,
        limit: 30,
        page: 1,
        sortType: 2 // Mais vendidos
      });

      const elegiveis = filtrarElegiveis(nodes, usados, categoria.precoMin);
      // Pega os top 12 mais vendidos e sorteia para variar a vitrine a cada dia
      const candidatos = embaralhar(elegiveis.slice(0, 12));

      for (const prod of candidatos) {
        if (escolhidos.length >= categoria.quantidade) break;
        usados.add(prod.itemId);
        escolhidos.push(montarCard(categoria, prod));
      }

      console.log(`[CatID ${categoria.productCatId} - ${categoria.tag}] ${escolhidos.length} item(ns) coletado(s).`);
    } catch (err) {
      console.warn(`[CatID ${categoria.productCatId}] falhou (${err.message}); usando fallback por termos.`);
    }
  }

  // 2) Completa com fallback por termos amplos se ainda faltarem itens
  if (escolhidos.length < categoria.quantidade && Array.isArray(categoria.fallbackKeywords)) {
    for (const kw of embaralhar(categoria.fallbackKeywords)) {
      if (escolhidos.length >= categoria.quantidade) break;
      try {
        const nodes = await chamarShopee(QUERY_POR_KEYWORD, {
          keyword: kw,
          limit: 15,
          page: 1,
          sortType: 2
        });
        const elegiveis = filtrarElegiveis(nodes, usados, categoria.precoMin);
        const top = embaralhar(elegiveis.slice(0, 6))[0];
        if (top) {
          usados.add(top.itemId);
          escolhidos.push(montarCard(categoria, top));
          console.log(`[Fallback "${kw}" - ${categoria.tag}] item selecionado.`);
        }
      } catch (err) {
        console.warn(`[Fallback "${kw}"] erro: ${err.message}`);
      }
    }
  }

  return escolhidos;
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

  const usados = new Set();
  const ofertasShopee = [];

  for (const cat of CATEGORIAS) {
    const itens = await coletarCategoria(cat, usados);
    ofertasShopee.push(...itens);
  }

  const ofertasFinais = [...carregarOfertasFixas(), ...embaralhar(ofertasShopee)];

  if (ofertasFinais.length === 0) {
    throw new Error('Nenhuma oferta obtida; mantendo o ofertas.json anterior.');
  }

  fs.writeFileSync('ofertas.json', `${JSON.stringify(ofertasFinais, null, 2)}\n`, 'utf8');
  console.log(`ofertas.json atualizado com ${ofertasFinais.length} ofertas.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
