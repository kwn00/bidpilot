// Writes a minimal HWP 5.0 document for the parser tests:
//   node lib/extract/__fixtures__/make-hwp5.mjs lib/extract/__fixtures__/minimal.hwp
// CFB (OLE2) container with FileHeader (5.0.3.0, compressed), a one-record
// DocInfo and BodyText/Section0 holding one PARA_HEADER + PARA_TEXT pair per
// paragraph, both raw-deflated as 한글 writes them. Only what a text extractor
// reads; 한글 itself may refuse to open it. Uses `cfb` (installed with hwp-convert).
import { writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import CFB from "cfb";

const PARAGRAPHS = [
  "2026년 가상시 통합민원시스템 유지관리 용역 입찰공고",
  "제3조(입찰참가자격) 1. 「소프트웨어 진흥법」 제58조에 따른 소프트웨어사업자(컴퓨터관련서비스사업, 업종코드 1468)로 등록한 자",
  "2. 「중소기업제품 구매촉진 및 판로지원에 관한 법률」에 따른 중소기업자간 경쟁제품으로, 중소기업자만 참가할 수 있습니다.",
  "3. 공고일 기준 최근 3년 이내 단일 계약금액 1억원 이상의 정보시스템 유지관리 수행 실적이 있는 자",
];

function record(tagId, level, data) {
  const big = data.length >= 0xfff;
  const head = Buffer.alloc(big ? 8 : 4);
  head.writeUInt32LE(((tagId & 0x3ff) | ((level & 0x3ff) << 10) | ((big ? 0xfff : data.length) << 20)) >>> 0, 0);
  if (big) head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data]);
}

const HWPTAG_BEGIN = 0x10;
const DOCUMENT_PROPERTIES = HWPTAG_BEGIN;
const PARA_HEADER = HWPTAG_BEGIN + 50;
const PARA_TEXT = HWPTAG_BEGIN + 51;

const header = Buffer.alloc(256);
header.write("HWP Document File", 0, "ascii");
header[32] = 0; // revision
header[33] = 3; // build
header[34] = 0; // minor
header[35] = 5; // major
header.writeUInt32LE(0x1, 36); // flags: compressed

const docProps = Buffer.alloc(26);
docProps.writeUInt16LE(1, 0); // section count
const docInfo = record(DOCUMENT_PROPERTIES, 0, docProps);

const body = [];
for (const p of PARAGRAPHS) {
  const text = Buffer.concat([Buffer.from(p, "utf16le"), Buffer.from([0x0d, 0x00])]);
  const ph = Buffer.alloc(22);
  ph.writeUInt32LE(text.length / 2, 0); // nChars
  ph.writeUInt16LE(1, 12); // charShapeCount
  ph.writeUInt16LE(1, 16); // lineAlignCount
  body.push(record(PARA_HEADER, 0, ph), record(PARA_TEXT, 1, text));
}

const cfb = CFB.utils.cfb_new();
CFB.utils.cfb_add(cfb, "/FileHeader", header);
CFB.utils.cfb_add(cfb, "/DocInfo", deflateRawSync(docInfo));
CFB.utils.cfb_add(cfb, "/BodyText/Section0", deflateRawSync(Buffer.concat(body)));
writeFileSync(process.argv[2] ?? "minimal.hwp", CFB.write(cfb, { type: "buffer" }));
