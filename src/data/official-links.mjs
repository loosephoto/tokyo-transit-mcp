/**
 * 公式防災・避難所ポータルリンク辞書（Issue #155）
 * 有料・契約データ源およびスクレイピングは使わず、無料公開の公式ポータルへ誘導する。
 * 収録 URL は HTTP 200 実疎通確認済みのもののみ。
 * 依存: なし（純データ・純関数）
 */

export const OFFICIAL_LINKS_LAST_VERIFIED = '2027-01-02';

// 気象庁 公式防災リンク
export const JMA_OFFICIAL_LINKS = {
  portal: 'https://www.jma.go.jp/bosai/',
  warning: 'https://www.jma.go.jp/bosai/warning/',
  tsunami: 'https://www.jma.go.jp/bosai/map.html#contents=tsunami',
  earthquake: 'https://www.jma.go.jp/bosai/map.html#contents=hypo',
  typhoon: 'https://www.jma.go.jp/bosai/map.html#contents=typhoon',
  risk: 'https://www.jma.go.jp/bosai/risk/',
};

// 国土交通省・国土地理院 ハザードマップポータルサイト（全国の指定緊急避難場所等）
export const NATIONAL_SHELTER_LINK = 'https://disaportal.gsi.go.jp/';

// 都道府県別 公式防災ポータル（JIS 都道府県コード先頭 2 桁）
export const PREFECTURE_OFFICIAL_LINKS = {
  '08': [
    {
      url: 'https://www.pref.ibaraki.jp/',
      label: {
        ja: '茨城県公式ホームページ（防災・危機管理情報）',
        en: 'Ibaraki Prefecture Official Portal (Disaster Info)',
        zh: '茨城县官方网站（防灾信息）',
      },
    },
  ],
  '09': [
    {
      url: 'https://www.bousai.pref.tochigi.lg.jp/',
      label: {
        ja: '防災とちぎ（栃木県防災ポータル）',
        en: 'Tochigi Prefecture Disaster Portal',
        zh: '栃木县防灾门户',
      },
    },
  ],
  '10': [
    {
      url: 'https://pref-gunma-bousai.my.salesforce-sites.com/',
      label: {
        ja: '群馬県防災ポータルサイト',
        en: 'Gunma Prefecture Disaster Portal',
        zh: '群马县防灾门户',
      },
    },
  ],
  '11': [
    {
      url: 'https://www.pref.saitama.lg.jp/theme/anzen/index.html',
      label: {
        ja: '埼玉県 防災・安全情報',
        en: 'Saitama Prefecture Disaster & Safety Info',
        zh: '埼玉县防灾・安全信息',
      },
    },
  ],
  '12': [
    {
      url: 'https://www.bousai.pref.chiba.lg.jp/',
      label: {
        ja: '千葉県防災ポータルサイト',
        en: 'Chiba Prefecture Disaster Portal',
        zh: '千叶县防灾门户',
      },
    },
  ],
  '13': [
    {
      url: 'https://map.bosai.metro.tokyo.lg.jp/',
      label: {
        ja: '東京都防災マップ（避難所・開設状況）',
        en: 'Tokyo Metropolitan Disaster Prevention Map (Shelters)',
        zh: '东京都防灾地图（避难所・开放状态）',
      },
    },
    {
      url: 'https://www.bousai.metro.tokyo.lg.jp/',
      label: {
        ja: '東京都防災ホームページ',
        en: 'Tokyo Metropolitan Disaster Prevention Portal',
        zh: '东京都防灾主页',
      },
    },
  ],
  '14': [
    {
      url: 'https://www.bousai.pref.kanagawa.jp/',
      label: {
        ja: '神奈川県災害情報ポータル',
        en: 'Kanagawa Prefecture Disaster Information Portal',
        zh: '神奈川县灾害信息门户',
      },
    },
  ],
  '19': [
    {
      url: 'https://www.pref.yamanashi.jp/bousai/index.html',
      label: {
        ja: '山梨県 防災情報',
        en: 'Yamanashi Prefecture Disaster Info',
        zh: '山梨县防灾信息',
      },
    },
  ],
  '22': [
    {
      url: 'https://www.pref.shizuoka.jp/bosaikinkyu/index.html',
      label: {
        ja: '静岡県 防災・緊急情報',
        en: 'Shizuoka Prefecture Disaster & Emergency Info',
        zh: '静冈县防灾・紧急信息',
      },
    },
  ],
};

// 自治体別 公式防災ポータル（GSI_MUNICIPALITY_LABELS の全 13 コード）
export const MUNICIPALITY_OFFICIAL_LINKS = {
  '13101': {
    url: 'https://bosai.city.chiyoda.lg.jp/',
    label: {
      ja: '千代田区防災ポータル',
      en: 'Chiyoda City Disaster Portal',
      zh: '千代田区防灾门户',
    },
  },
  '13102': {
    url: 'https://bosai.city.chuo.lg.jp/',
    label: {
      ja: '中央区防災ポータル',
      en: 'Chuo City Disaster Portal',
      zh: '中央区防灾门户',
    },
  },
  '13103': {
    url: 'https://city-minato.my.site.com/',
    label: {
      ja: '港区防災ポータル',
      en: 'Minato City Disaster Portal',
      zh: '港区防灾门户',
    },
  },
  '13104': {
    url: 'https://www.city.shinjuku.lg.jp/anzen/index.html',
    label: {
      ja: '新宿区防災・安全情報',
      en: 'Shinjuku City Disaster & Safety Info',
      zh: '新宿区防灾・安全信息',
    },
  },
  '13105': {
    url: 'https://bosai.city.bunkyo.lg.jp/',
    label: {
      ja: '文京区防災ポータル',
      en: 'Bunkyo City Disaster Portal',
      zh: '文京区防灾门户',
    },
  },
  '13106': {
    url: 'https://www.city.taito.lg.jp/bosai/jyouhou/bosaiportai/bosaiportal.html',
    label: {
      ja: '台東区防災ポータル',
      en: 'Taito City Disaster Portal',
      zh: '台东区防灾门户',
    },
  },
  '13107': {
    url: 'https://www.city.sumida.lg.jp/anzen_anshin/bousai/index.html',
    label: {
      ja: '墨田区防災情報',
      en: 'Sumida City Disaster Prevention Info',
      zh: '墨田区防灾信息',
    },
  },
  '13108': {
    url: 'https://bosai.city.koto.lg.jp/',
    label: {
      ja: '江東区防災ポータル',
      en: 'Koto City Disaster Portal',
      zh: '江东区防灾门户',
    },
  },
  '13109': {
    url: 'https://bosai.city.shinagawa.tokyo.jp/',
    label: {
      ja: '品川区防災ポータル',
      en: 'Shinagawa City Disaster Portal',
      zh: '品川区防灾门户',
    },
  },
  '13111': {
    url: 'https://bosaipotal.city.ota.tokyo.jp/',
    label: {
      ja: '大田区防災ポータル',
      en: 'Ota City Disaster Portal',
      zh: '大田区防灾门户',
    },
  },
  '13113': {
    url: 'https://bosai.city.shibuya.tokyo.jp/',
    label: {
      ja: '渋谷区防災ポータル',
      en: 'Shibuya City Disaster Portal',
      zh: '涩谷区防灾门户',
    },
  },
  '13116': {
    url: 'https://bosai.city.toshima.lg.jp/',
    label: {
      ja: '豊島区防災ポータル',
      en: 'Toshima City Disaster Portal',
      zh: '丰岛区防灾门户',
    },
  },
  '14100': {
    url: 'https://bousai.city.yokohama.lg.jp/',
    label: {
      ja: '横浜市防災情報ポータル',
      en: 'Yokohama City Disaster Information Portal',
      zh: '横滨市防灾信息门户',
    },
  },
  '14130': {
    url: 'https://portal.kikikanri.city.kawasaki.jp/',
    label: {
      ja: '川崎市防災ポータル',
      en: 'Kawasaki City Disaster Portal',
      zh: '川崎市防灾门户',
    },
  },
};

const JMA_LABELS = {
  portal: {
    ja: '気象庁 防災情報',
    en: 'JMA Disaster Information',
    zh: '日本气象厅 防灾信息',
  },
  warning: {
    ja: '気象庁 警報・注意報',
    en: 'JMA Weather Warnings & Advisories',
    zh: '日本气象厅 警报・注意报',
  },
  tsunami: {
    ja: '気象庁 津波情報',
    en: 'JMA Tsunami Information',
    zh: '日本气象厅 海啸信息',
  },
  earthquake: {
    ja: '気象庁 地震情報',
    en: 'JMA Earthquake Information',
    zh: '日本气象厅 地震信息',
  },
  typhoon: {
    ja: '気象庁 台風情報',
    en: 'JMA Typhoon Information',
    zh: '日本气象厅 台风信息',
  },
  risk: {
    ja: '気象庁 キキクル（危険度分布）',
    en: 'JMA Kikikuru (Risk Map)',
    zh: '日本气象厅 灾害风险分布图',
  },
};

const NATIONAL_LABELS = {
  ja: '国土地理院 ハザードマップポータルサイト',
  en: 'GSI Hazard Map Portal Site',
  zh: '日本国土地理院 灾害风险地图门户',
};

const PORTAL_NOTES = {
  municipality: {
    ja: '避難所の最新開設状況・混雑状況は自治体公式ポータルでご確認ください（自動取得は行っていません）。',
    en: 'Check the official municipal portal for current shelter opening status and capacity (not scraped automatically).',
    zh: '请通过地方政府官方门户确认避难所的最新开放状态与拥挤程度（未进行自动抓取）。',
  },
  prefecture: {
    ja: '広域の避難情報・防災マップを公式ページでご確認ください。',
    en: 'Check the official prefectural page for area-wide evacuation info and hazard maps.',
    zh: '请在官方页面确认广域避难信息与防灾地图。',
  },
  national: {
    ja: '自治体コード未登録地点や広域確認では国のハザードマップポータルをご利用ください。',
    en: 'Use the national hazard map portal for uncovered municipalities or wider checks.',
    zh: '对于未登录的自治体或广域确认，请使用国家级灾害风险地图门户。',
  },
  jma: {
    ja: '最新の警報・注意報・災害情報は気象庁公式情報でご確認ください。',
    en: 'Verify the latest warnings and disaster updates on the official JMA website.',
    zh: '请通过日本气象厅官方网站确认最新警报与灾害信息。',
  },
};

function pickLang(obj, lang) {
  return obj?.[lang] || obj?.ja || '';
}

function jmaKeysForHazard(hazardType) {
  switch (hazardType) {
    case 'tsunami':
      return ['tsunami', 'portal'];
    case 'earthquake':
      return ['earthquake', 'tsunami'];
    case 'typhoon':
      return ['typhoon', 'warning'];
    case 'flood':
      return ['risk', 'warning'];
    case 'fire':
    case 'maritime_safety_unknown':
    default:
      return ['portal', 'warning'];
  }
}

/**
 * 自治体コード・都道府県コード・災害種別・言語から公式情報誘導リンク配列を組み立てる。
 * 自治体コード・都道府県コードがいずれも未解決の場合は都道府県を推測せず、国ポータル＋気象庁リンクを返す。
 */
export function buildOfficialLinks({ municipalityCode = null, prefectureCode = null, hazardType = 'earthquake', userLang = 'ja' } = {}) {
  const L = (userLang === 'en' || userLang === 'zh') ? userLang : 'ja';
  const links = [];
  const seenUrls = new Set();
  const pushLink = (scope, label, url, note) => {
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    links.push({ scope, type: 'official_portal', label, url, note });
  };

  const code = municipalityCode ? String(municipalityCode).trim() : '';
  const explicitPref = prefectureCode ? String(prefectureCode).trim() : '';
  const hasMuniLink = Boolean(code && MUNICIPALITY_OFFICIAL_LINKS[code]);
  const derivedPref = /^\d{5}$/.test(code) ? code.slice(0, 2) : (/^\d{2}$/.test(explicitPref) ? explicitPref : '');
  const prefLinks = derivedPref ? (PREFECTURE_OFFICIAL_LINKS[derivedPref] || []) : [];

  if (hasMuniLink) {
    const muni = MUNICIPALITY_OFFICIAL_LINKS[code];
    pushLink('municipality', pickLang(muni.label, L), muni.url, pickLang(PORTAL_NOTES.municipality, L));
    for (const pref of prefLinks) {
      pushLink('prefecture', pickLang(pref.label, L), pref.url, pickLang(PORTAL_NOTES.prefecture, L));
    }
  } else if (prefLinks.length > 0) {
    for (const pref of prefLinks) {
      pushLink('prefecture', pickLang(pref.label, L), pref.url, pickLang(PORTAL_NOTES.prefecture, L));
    }
  } else {
    // 自治体コード・都道府県コード未解決時は都道府県を誤推定せず、国のポータルを返す
    pushLink('national', pickLang(NATIONAL_LABELS, L), NATIONAL_SHELTER_LINK, pickLang(PORTAL_NOTES.national, L));
  }

  for (const key of jmaKeysForHazard(hazardType)) {
    const url = JMA_OFFICIAL_LINKS[key];
    const label = pickLang(JMA_LABELS[key], L);
    pushLink('jma', label, url, pickLang(PORTAL_NOTES.jma, L));
  }

  // 自治体または都道府県解決済みでも国のハザードマップを補助として末尾に追加
  if (hasMuniLink || prefLinks.length > 0) {
    pushLink('national', pickLang(NATIONAL_LABELS, L), NATIONAL_SHELTER_LINK, pickLang(PORTAL_NOTES.national, L));
  }

  return links;
}
