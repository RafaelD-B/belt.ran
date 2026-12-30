import { describe, it, expect } from "vitest";
import { licenseExpiry, licenseHas, NO_LICENSE, type LicenseStatus } from "./license";

const lic = { id: "1", sub: "Fulano", features: ["dba"], iat: 0, exp: null };

describe("licenseHas", () => {
  it("só licença válida com o recurso libera", () => {
    expect(licenseHas({ state: "valid", license: lic, reason: null }, "dba")).toBe(true);
    expect(licenseHas(NO_LICENSE, "dba")).toBe(false);
    expect(licenseHas({ state: "valid", license: { ...lic, features: [] }, reason: null }, "dba")).toBe(false);
    // expirada ainda traz o payload, mas não libera
    const expired: LicenseStatus = { state: "expired", license: lic, reason: "licença expirada" };
    expect(licenseHas(expired, "dba")).toBe(false);
  });
});

describe("licenseExpiry", () => {
  it("perpétua → null; senão a data (UTC)", () => {
    expect(licenseExpiry(lic)).toBeNull();
    expect(licenseExpiry({ ...lic, exp: Date.UTC(2027, 0, 15) / 1000 })).toBe("2027-01-15");
  });
});
