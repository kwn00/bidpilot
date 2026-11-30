// Tiny documents built in memory for the parser tests.

import JSZip from "jszip";

/** A valid PDF with one Helvetica text line per entry, one page per inner array. ASCII only. */
export function makePdf(pages: string[][]): Uint8Array {
  const objs: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((lines, i) => {
    const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, "\\$&")}) Tj T*`).join(" ")} ET`;
    objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objs[5 + i * 2] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let k = 1; k < objs.length; k++) {
    offsets[k] = out.length;
    out += `${k} 0 obj\n${objs[k]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let k = 1; k < objs.length; k++) out += `${String(offsets[k]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** OWPML paragraphs: each string is one <hp:p>; a string[][] is a table (rows × cells). */
export type HwpxBlock = string | string[][];

export function owpmlSection(blocks: HwpxBlock[]): string {
  const para = (t: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${esc(t)}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0"/></hp:linesegarray></hp:p>`;
  const body = blocks
    .map((b) =>
      typeof b === "string"
        ? para(b)
        : `<hp:p><hp:run><hp:tbl>${b.map((row) => `<hp:tr>${row.map((cell) => `<hp:tc><hp:subList>${para(cell)}</hp:subList></hp:tc>`).join("")}</hp:tr>`).join("")}</hp:tbl></hp:run></hp:p>`,
    )
    .join("\n  ");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>
<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">
  <hp:p><hp:run><hp:secPr textDirection="HORIZONTAL"><hp:pagePr width="59528"/></hp:secPr></hp:run></hp:p>
  ${body}
</hs:sec>`;
}

/** A minimal HWPX package: mimetype first (stored), then Contents/section*.xml. */
export async function makeHwpx(sections: string[]): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" });
  zip.file("META-INF/container.xml", '<?xml version="1.0"?><container/>');
  sections.forEach((xml, i) => zip.file(`Contents/section${i}.xml`, xml));
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}
