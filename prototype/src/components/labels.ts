import type { ContractMethod } from "../engine/types";

export const METHOD_LABEL: { [K in ContractMethod]: string } = {
  negotiation: "협상에 의한 계약",
  qualification: "적격심사",
};

export const METHOD_SHORT: { [K in ContractMethod]: string } = {
  negotiation: "협상",
  qualification: "적격심사",
};
