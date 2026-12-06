import { describe, expect, it } from "vitest";
import { checkJsonLd } from "../src/audit/jsonld.ts";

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

  it("reports a block that isn't JSON", () => {
    expect(checkJsonLd(['{"@type": "Florist",}'], "").errors[0]).toMatch(/not valid JSON/);
  });
});
