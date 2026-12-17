import { describe, expect, it } from "vitest";
import { swBasisLabels, titleOnlySw } from "./sw-basis";

describe("titleOnlySw", () => {
  it("is true only when every reason is the title", () => {
    expect(titleOnlySw({ swReasons: ["공고명 'GIS DB 구축'"] })).toBe(true);
    expect(titleOnlySw({ swReasons: ["공고명 '전산', '시스템'"] })).toBe(true);
    expect(titleOnlySw({ swReasons: ["업종 1468", "공고명 '정보시스템'"] })).toBe(false);
    expect(titleOnlySw({ swReasons: ["정보화사업"] })).toBe(false);
    expect(titleOnlySw({ swReasons: ["분류 'ICT 서비스 > 소프트웨어'", "공고명 '유지보수'"] })).toBe(false);
  });

  it("is false when the reasons are not known (demo notices, rows stored without them)", () => {
    expect(titleOnlySw({})).toBe(false);
    expect(titleOnlySw({ swReasons: [] })).toBe(false);
  });
});

describe("swBasisLabels", () => {
  it("puts each collector reason in plain words", () => {
    expect(
      swBasisLabels(["정보화사업", "SW사업", "업종 1468", "분류 'ICT 서비스 > 소프트웨어 유지보수'", "공고명 '정보시스템'"]),
    ).toEqual([
      "정보화사업 공고",
      "SW사업 대상",
      "참가 업종 소프트웨어사업자(1468)",
      "조달분류 ICT 서비스 > 소프트웨어 유지보수",
      "공고명 '정보시스템'",
    ]);
  });

  it("keeps an unknown reason as it is and drops repeats", () => {
    expect(swBasisLabels(["업종 9999", "새 근거", "새 근거"])).toEqual(["참가 업종 9999", "새 근거"]);
  });
});
