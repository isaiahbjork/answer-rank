import { describe, expect, it } from "vitest";
import { checkClaim, checkJsonLd } from "../src/audit/jsonld.ts";

const markup = JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "RoofingContractor",
      "@id": "https://example.com/#biz",
      name: "Northpeak Roofing & Exteriors",
      telephone: "+1-612-555-0187",
      url: "https://example.com/",
      address: {
        "@type": "PostalAddress",
        streetAddress: "2418 Snelling Ave N",
        addressLocality: "Roseville",
        addressRegion: "MN",
      },
      areaServed: [{ "@type": "City", name: "St. Paul, MN" }],
      aggregateRating: { "@type": "AggregateRating", ratingValue: "4.9", reviewCount: 1240 },
      openingHours: ["Mo-Fr 07:00-18:00"],
      foundingDate: "2004-03-01",
    },
    {
      "@type": "FAQPage",
      mainEntity: [
        {
          "@type": "Question",
          name: "Can you replace a roof in winter?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Yes, down to about 20°F, and we only tear off what we can close up the same day.",
          },
        },
      ],
    },
  ],
});

const page = `Northpeak Roofing and Exteriors. Call (612) 555-0187. 2418 Snelling Ave N, Roseville.
Serving Minneapolis, St. Paul and Edina since 2004. Rated 4.9 from 1,240 reviews. Mon–Fri 7a–6p.
Can you replace a roof in winter? Yes, down to about 20°F, and we only tear off what we can close up the same day.`;

describe("JSON-LD against the visible text", () => {
  it("finds every claim a reader can check, in whatever format the page writes it", () => {
    const r = checkJsonLd([markup], page);
    expect(r.errors).toEqual([]);
    expect(r.types).toEqual([
      "RoofingContractor",
      "PostalAddress",
      "City",
      "AggregateRating",
      "FAQPage",
      "Question",
      "Answer",
    ]);
    expect(r.claims.filter((c) => !c.found)).toEqual([]);
    expect(r.claims.map((c) => c.kind)).toEqual([
      "text",
      "phone",
      "text",
      "text",
      "text",
      "number",
      "number",
      "time",
      "year",
      "text",
      "text",
    ]);
  });

  it("flags markup that says something the page doesn't", () => {
    const r = checkJsonLd(
      [markup],
      page.replace("1,240 reviews", "1,204 reviews").replace("(612) 555-0187", "(612) 555-0100"),
    );
    expect(r.claims.filter((c) => !c.found).map((c) => c.path)).toEqual([
      "RoofingContractor.telephone",
      "RoofingContractor.aggregateRating.AggregateRating.reviewCount",
    ]);
  });

  it("matches phone numbers outside North America, written the national way", () => {
    const phone = (value: string, page: string) =>
      checkClaim({ kind: "phone", path: "telephone", value }, `call us on ${page} today`).found;
    expect(phone("+44 20 7946 0958", "020 7946 0958")).toBe(true);
    expect(phone("+44 (0)20 7946 0958", "+44 20 7946 0958")).toBe(true);
    expect(phone("+61 2 9876 5432", "(02) 9876 5432")).toBe(true);
    expect(phone("+49 30 1234567", "030 1234567")).toBe(true);
    expect(phone("+1-612-555-0187", "(612) 555-0187")).toBe(true);
    expect(phone("020 7946 0958", "+44 20 7946 0958")).toBe(true);
    expect(phone("+44 20 7946 0958", "020 7946 0959")).toBe(false);
    expect(phone("+1-612-555-0187", "555-0187")).toBe(false);
  });

  it("reports a block that isn't JSON", () => {
    expect(checkJsonLd(['{"@type": "Florist",}'], "").errors[0]).toMatch(/not valid JSON/);
  });
});
