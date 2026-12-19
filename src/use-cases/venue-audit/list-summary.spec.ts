import { describe, expect, it } from "vitest";
import { hasAuditBenefitChange } from "./list-summary";

describe("commercial audit summary", () => {
    it("ignores a snapshot with unchanged benefits and a negotiated price change", () => {
        expect(hasAuditBenefitChange([{ field: "services",
            before: [{ serviceId: "photo", courtesyQuantity: 2, amountCents: 200 }],
            after: [{ serviceId: "photo", courtesyQuantity: 2, amountCents: 300 }],
        }, { field: "discountPercent", before: null, after: 0 }])).toBe(false);
    });

    it("recognizes benefits removed or changed on individual services or options", () => {
        expect(hasAuditBenefitChange([{ field: "discountPercent", before: 12, after: 0 }])).toBe(true);
        expect(hasAuditBenefitChange([{ field: "services",
            before: [{ serviceId: "photo", courtesyQuantity: 1 }, { serviceId: "sound", courtesyQuantity: 0 }],
            after: [{ serviceId: "photo", courtesyQuantity: 0 }, { serviceId: "sound", courtesyQuantity: 1 }],
        }])).toBe(true);
        expect(hasAuditBenefitChange([{ field: "optionAdjustments",
            before: [{ optionId: "option", halfGuestCount: 1 }],
            after: [{ optionId: "option", halfGuestCount: 2 }],
        }])).toBe(true);
    });

    it("does not treat published prices alone as a change from a prior record", () => {
        expect(hasAuditBenefitChange([{ field: "optionPrices", before: null, after: [{ optionId: "a", discountPercent: 10 }] }])).toBe(false);
    });
});
