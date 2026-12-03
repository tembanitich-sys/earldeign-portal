import "server-only";
import path from "node:path";
import fs from "node:fs";
import QRCode from "qrcode";
import { Document, Font, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { ReactNode } from "react";
import type { JvRow } from "./access";
import { fmtDate, fmtDateTime } from "./dates";
import { formatMinor } from "./money";

const fontDir = path.join(process.cwd(), "node_modules/@fontsource/inter/files");
let fontsReady = false;
function fonts() {
  if (fontsReady) return;
  if (fs.existsSync(path.join(fontDir, "inter-latin-400-normal.woff"))) {
    Font.register({
      family: "Inter",
      fonts: [
        { src: path.join(fontDir, "inter-latin-400-normal.woff"), fontWeight: 400 },
        { src: path.join(fontDir, "inter-latin-600-normal.woff"), fontWeight: 600 },
        { src: path.join(fontDir, "inter-latin-700-normal.woff"), fontWeight: 700 },
      ],
    });
  }
  Font.registerHyphenationCallback((w) => [w]);
  fontsReady = true;
}

const INK = "#111827", SLATE = "#6B7280", BORDER = "#E5E7EB", GOLD = "#C49A1A";

const st = StyleSheet.create({
  page: { fontFamily: "Inter", fontSize: 9.5, color: INK, paddingTop: 40, paddingBottom: 56, paddingHorizontal: 44, lineHeight: 1.45 },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 8 },
  company: { fontSize: 13, fontWeight: 700 },
  small: { fontSize: 8.5, color: SLATE },
  rule: { height: 1.5, backgroundColor: GOLD, width: 40, marginVertical: 10 },
  title: { fontSize: 18, fontWeight: 700, lineHeight: 1.25, marginBottom: 4 },
  h3: { fontSize: 10.5, fontWeight: 600, marginTop: 14, marginBottom: 6 },
  facts: { flexDirection: "row", flexWrap: "wrap" },
  fact: { width: "50%", marginBottom: 6, paddingRight: 8 },
  factK: { fontSize: 8, color: SLATE },
  table: { borderTopWidth: 1, borderTopColor: BORDER },
  tr: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: BORDER, paddingVertical: 5 },
  th: { fontSize: 8, color: SLATE, fontWeight: 600 },
  num: { textAlign: "right", fontFamily: "Inter" },
  total: { flexDirection: "row", borderTopWidth: 1, borderTopColor: INK, paddingVertical: 5, fontWeight: 600 },
  sigRow: { flexDirection: "row", marginTop: 8 },
  sig: { flex: 1, marginRight: 10, borderTopWidth: 1, borderTopColor: INK, paddingTop: 4, marginTop: 28 },
  footer: { position: "absolute", bottom: 24, left: 44, right: 44, flexDirection: "row", justifyContent: "space-between", fontSize: 7.5, color: SLATE },
  qr: { width: 64, height: 64 },
  box: { borderWidth: 1, borderColor: BORDER, padding: 8, marginTop: 6 },
});

/**
 * Dense layout: used for the requisition so a normal one (up to about 10 lines and 10 approval
 * steps) prints on one A4 page. Body text stays at 8.5pt; longer ones still run onto page 2.
 */
const dn = StyleSheet.create({
  page: { fontSize: 8.5, paddingTop: 26, paddingBottom: 38, paddingHorizontal: 34, lineHeight: 1.3 },
  company: { fontSize: 11 },
  small: { fontSize: 7.5 },
  rule: { marginVertical: 6 },
  title: { fontSize: 14, marginBottom: 2 },
  h3: { fontSize: 9, marginTop: 8, marginBottom: 3 },
  fact: { width: "33.33%", marginBottom: 3 },
  factK: { fontSize: 7 },
  tr: { paddingVertical: 2.5 },
  th: { fontSize: 7 },
  total: { paddingVertical: 3 },
  sigRow: { marginTop: 2 },
  sig: { marginTop: 20, paddingTop: 2 },
  footer: { bottom: 16, left: 34, right: 34, fontSize: 7 },
  qr: { width: 50, height: 50 },
  box: { padding: 5, marginTop: 4 },
});
type Key = keyof typeof dn;
function styler(dense: boolean) {
  return <K extends keyof typeof st>(k: K) => (dense && k in dn ? [st[k], dn[k as Key]] : st[k]) as typeof st[K];
}

/** Two blocks side by side (e.g. disbursement and acquittal). */
function ColumnsBlock({ children }: { children: ReactNode[] }) {
  return <View style={{ flexDirection: "row" }}>{children.map((c, i) => <View key={i} style={{ flex: 1, paddingRight: i < children.length - 1 ? 12 : 0 }}>{c}</View>)}</View>;
}

export type Col = { label: string; width: string; num?: boolean };

/** PDF building blocks; pdfKit(true) gives the dense one-page variant. */
export function pdfKit(dense: boolean) {
  const s = styler(dense);

function Table({ cols, rows, totals }: { cols: Col[]; rows: (string | ReactNode)[][]; totals?: (string | null)[][] }) {
  return (
    <View style={st.table}>
      <View style={s("tr")} fixed>{cols.map((c, i) => <Text key={i} style={[s("th"), { width: c.width }, c.num ? st.num : {}].flat()}>{c.label}</Text>)}</View>
      {rows.map((r, i) => (
        <View key={i} style={s("tr")} wrap={false}>{r.map((cell, j) => <Text key={j} style={[{ width: cols[j].width, paddingRight: 4 }, cols[j].num ? st.num : {}]}>{cell as string}</Text>)}</View>
      ))}
      {totals?.map((t, i) => (
        <View key={`t${i}`} style={s("total")}>{t.map((cell, j) => <Text key={j} style={[{ width: cols[j].width }, cols[j].num ? st.num : {}]}>{cell ?? ""}</Text>)}</View>
      ))}
    </View>
  );
}

function Facts({ items, columns }: { items: [string, string | null | undefined][]; columns?: number }) {
  const width = columns ? { width: `${100 / columns}%` } : {};
  return <View style={st.facts}>{items.map(([k, v]) => <View key={k} style={[s("fact"), width].flat()}><Text style={s("factK")}>{k}</Text><Text>{v || "–"}</Text></View>)}</View>;
}

function Signatures({ labels }: { labels: string[] }) {
  return (
    <View style={s("sigRow")} wrap={false}>
      {labels.map((l) => <View key={l} style={s("sig")}><Text style={s("small")}>{l}</Text><Text style={[s("small"), { marginTop: 6 }].flat()}>Name / date</Text></View>)}
    </View>
  );
}

const H3 = ({ children }: { children: ReactNode }) => (<Text style={s("h3")}>{children}</Text>);
const P = ({ children, small }: { children: ReactNode; small?: boolean }) => (<Text style={small ? s("small") : undefined}>{children}</Text>);
const Box = ({ children }: { children: ReactNode }) => (<View style={s("box")}>{children}</View>);
  return { Table, Facts, Signatures, H3, P, Box, Columns: ColumnsBlock };
}
const kit = pdfKit(false);
export const { Table, Facts, Signatures, H3, P, Box, Columns } = kit;
export const m = (minor: number | null | undefined) => (minor === null || minor === undefined ? "–" : formatMinor(minor));

/** Letterhead of the JV's front-facing company, document title, QR code linking to the record. */
export async function renderDoc(opts: { jv: JvRow; title: string; number: string; subtitle?: string; verifyUrl: string; children: ReactNode; landscape?: boolean; dense?: boolean }) {
  fonts();
  const qr = await QRCode.toDataURL(opts.verifyUrl, { margin: 0, width: 160 });
  const j = opts.jv;
  let logo: { data: Buffer; format: "png" | "jpg" } | null = null;
  if (j.logoKey && j.logoMime) {
    const { storage } = await import("./storage");
    const data = await storage().get(j.logoKey);
    if (data) logo = { data, format: j.logoMime === "image/png" ? "png" : "jpg" };
  }
  const tax = [j.vatNo && `VAT ${j.vatNo}`, j.bpNo && `BP ${j.bpNo}`, j.tin && `TIN ${j.tin}`].filter(Boolean).join(" · ");
  const doc = <Letterhead {...opts} dense={Boolean(opts.dense)} qr={qr} logo={logo} tax={tax} />;
  return renderToBuffer(doc);
}

/** Exact width and height for the logo, so it is drawn flush left rather than centred in a wider box. */
function logoBox(data: Buffer, height: number, marginBottom: number) {
  let w = 0, h = 0;
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) { w = data.readUInt32BE(16); h = data.readUInt32BE(20); } // PNG
  else if (data[0] === 0xff && data[1] === 0xd8) { // JPEG: find the frame header
    for (let i = 2; i + 9 < data.length;) {
      if (data[i] !== 0xff) break;
      const marker = data[i + 1], len = data.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) { h = data.readUInt16BE(i + 5); w = data.readUInt16BE(i + 7); break; }
      i += 2 + len;
    }
  }
  const ratio = w && h ? w / h : 3;
  const maxW = 200;
  const width = Math.min(height * ratio, maxW);
  return { width, height: width / ratio, marginBottom };
}

function Letterhead(opts: { jv: JvRow; title: string; number: string; subtitle?: string; children: ReactNode; landscape?: boolean; dense: boolean; qr: string; logo: { data: Buffer; format: "png" | "jpg" } | null; tax: string }) {
  const s = styler(opts.dense);
  const dense = opts.dense;
  const j = opts.jv;
  return (
    <Document title={`${opts.title} ${opts.number}`} author={j.companyName} creator="Earldeign Portal">
      <Page size="A4" orientation={opts.landscape ? "landscape" : "portrait"} style={s("page")}>
        <View style={st.head}>
          <View style={{ maxWidth: "70%" }}>
            {/* With a logo, the logo carries the name: it sits flush left over the address, no repeated name. */}
            {opts.logo ? <Image src={opts.logo} style={logoBox(opts.logo.data, dense ? 40 : 48, dense ? 4 : 6)} /> : <Text style={s("company")}>{j.companyName}</Text>}
            {j.companyAddress ? <Text style={s("small")}>{j.companyAddress}</Text> : null}
            <Text style={s("small")}>{[j.companyPhone, j.companyEmail].filter(Boolean).join(" · ")}</Text>
            {opts.tax ? <Text style={s("small")}>{opts.tax}</Text> : null}
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Image style={s("qr")} src={opts.qr} />
            <Text style={[s("small"), { marginTop: 2 }].flat()}>Scan to verify in the portal</Text>
          </View>
        </View>
        <View style={s("rule")} />
        <Text style={s("title")}>{opts.title}</Text>
        <Text style={{ fontWeight: 600, marginBottom: dense ? 4 : 12, lineHeight: 1.3 }}>{opts.number}{opts.subtitle ? `  ·  ${opts.subtitle}` : ""}</Text>
        {opts.children}
        <View style={s("footer")} fixed>
          <Text>{j.name} · Generated {fmtDateTime(new Date())} by Earldeign Portal. The portal record is the source of truth.</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

export { fmtDate };
