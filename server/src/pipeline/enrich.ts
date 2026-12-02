import { UA, type OsmPlace } from "../geo/osm";

export type Enriched = {
  wikidata?: string;
  wiki_title?: string;
  wiki_lang?: string;
  extract?: string;
  description?: string;
  image?: { url: string; credit: string };
  wiki_url?: string;
  sitelinks?: number;
  height_m?: number;
};

const H = { "User-Agent": UA, Accept: "application/json" };

function commonsUrl(file: string, width = 900) {
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/^File:/, ""))}?width=${width}`;
}

/** Facts and photos for every place. Never throws; missing data stays missing. */
export async function enrich(places: OsmPlace[]): Promise<Map<string, Enriched>> {
  const out = new Map<string, Enriched>();
  for (const p of places) {
    const e: Enriched = {};
    if (p.tags.wikidata) e.wikidata = p.tags.wikidata.split(";")[0].trim();
    if (p.tags.wikipedia) {
      const [lang, ...rest] = p.tags.wikipedia.split(":");
      e.wiki_lang = rest.length ? lang : "en";
      e.wiki_title = rest.length ? rest.join(":") : lang;
    }
    if (p.tags.image?.startsWith("http")) e.image = { url: p.tags.image, credit: "OpenStreetMap contributor" };
    else if (p.tags.wikimedia_commons?.startsWith("File:")) e.image = { url: commonsUrl(p.tags.wikimedia_commons), credit: "Wikimedia Commons" };
    out.set(p.id, e);
  }

  // 1) Wikidata: image (P18), English sitelink, description, height (P2048)
  const qids = [...new Set([...out.values()].map((e) => e.wikidata).filter((q): q is string => Boolean(q)))];
  for (let start = 0; start < qids.length; start += 50) {
    try {
      const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims|sitelinks|descriptions&languages=en&ids=${qids.slice(start, start + 50).join("|")}`;
      const json = (await (await fetch(url, { headers: H, signal: AbortSignal.timeout(8000) })).json()) as {
        entities?: Record<
          string,
          {
            descriptions?: { en?: { value?: string } };
            sitelinks?: Record<string, { title?: string }>;
            claims?: {
              P18?: { mainsnak?: { datavalue?: { value?: string } } }[];
              P2048?: { mainsnak?: { datavalue?: { value?: { amount?: string; unit?: string } } } }[];
            };
          }
        >;
      };
      for (const e of out.values()) {
        const ent = e.wikidata ? json.entities?.[e.wikidata] : undefined;
        if (!ent) continue;
        e.description = ent.descriptions?.en?.value;
        e.sitelinks = Object.keys(ent.sitelinks ?? {}).filter(
          (k) => k.endsWith("wiki") && !/^(commons|species|wikidata|meta|mediawiki|sources)wiki$/.test(k),
        ).length;
        const p18 = ent.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
        const hv = ent.claims?.P2048?.[0]?.mainsnak?.datavalue?.value;
        const amount = Number(hv?.amount);
        if (Number.isFinite(amount) && amount > 0) {
          const unit = hv?.unit ?? "";
          e.height_m = unit.endsWith("Q3710") ? amount * 0.3048 : unit.endsWith("Q11573") ? amount : undefined;
        }
        if (p18 && !e.image) e.image = { url: commonsUrl(p18), credit: "Wikimedia Commons" };
        const en = ent.sitelinks?.enwiki?.title;
        if (en) {
          e.wiki_title = en;
          e.wiki_lang = "en";
        } else if (!e.wiki_title && ent.sitelinks?.dawiki?.title) {
          e.wiki_title = ent.sitelinks.dawiki.title;
          e.wiki_lang = "da";
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 2) Wikipedia summaries in parallel
  await Promise.all(
    [...out.values()]
      .filter((e) => e.wiki_title)
      .map(async (e) => {
        try {
          const url = `https://${e.wiki_lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(e.wiki_title!.replace(/ /g, "_"))}`;
          const res = await fetch(url, { headers: H, signal: AbortSignal.timeout(6000) });
          if (!res.ok) return;
          const j = (await res.json()) as {
            extract?: string;
            content_urls?: { desktop?: { page?: string } };
            originalimage?: { source?: string };
            thumbnail?: { source?: string };
          };
          e.extract = j.extract;
          e.wiki_url = j.content_urls?.desktop?.page;
          const img = j.originalimage?.source || j.thumbnail?.source;
          if (img && !e.image) e.image = { url: img, credit: "Wikipedia" };
        } catch {
          /* ignore */
        }
      }),
  );
  return out;
}
