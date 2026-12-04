import { describe, expect, it, vi } from "vite-plus/test";
import {
  normalizeCe8aCode,
  reviewCe8aAssignment,
} from "../../supabase/functions/analyze-result/form-identity";
import {
  createAnalyzeResultHandler,
  validImage,
  validateResult,
} from "../../supabase/functions/analyze-result/handler";

const imageBase64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]).toString(
  "base64",
);

it("matches the code in the photographed EC8A despite padding, punctuation and OCR place variants", () => {
  const assigned = "24-08-07-023";
  const form = {
    election_title: "2023 GOVERNORSHIP ELECTION",
    state: "LAGOS",
    local_government_area: "Eti Osa",
    registration_area: "ADO / LANGBASA",
    polling_unit_code: "024-08-07-023",
    polling_unit: "1, IDOWU BAALE STR. OFF ADO RD. OKEIRA KEKERE",
  };
  expect(normalizeCe8aCode(form.polling_unit_code)).toBe(assigned);
  expect(normalizeCe8aCode("024 – 8 / 7 − 23")).toBe(assigned);
  expect(normalizeCe8aCode("024 08 07 023")).toBe(assigned);
  expect(normalizeCe8aCode("024-000-07-023")).toBeNull();
  expect(reviewCe8aAssignment(form, "governorship", assigned)).toEqual([]);

  expect(
    reviewCe8aAssignment({ ...form, polling_unit_code: "24-08-07-024" }, "presidential", assigned),
  ).toEqual([
    {
      kind: "mismatch",
      field: "election",
      message: "Scanned election: Governorship. Selected election: Presidential.",
    },
    {
      kind: "mismatch",
      field: "polling_unit",
      message: "Scanned code: 24-08-07-024. Assigned code: 24-08-07-023.",
    },
  ]);
  expect(
    reviewCe8aAssignment({ ...form, polling_unit_code: null }, "governorship", assigned),
  ).toMatchObject([{ kind: "unverified", field: "polling_unit" }]);
  expect(reviewCe8aAssignment(form, undefined, assigned)).toEqual([]);
});

const result = {
  number_of_voters_on_register: 100,
  number_of_accredited_voters: 80,
  number_of_ballot_papers_issued: 80,
  number_of_unused_ballot_papers: 20,
  number_of_spoiled_ballot_papers: 1,
  number_of_rejected_ballots: 1,
  number_of_valid_votes: 78,
  total_number_of_used_ballots: 80,
  political_party_results: [{ party: "ADC", votes_in_figures: 78 }],
};

const request = () =>
  new Request("https://example.supabase.co/functions/v1/analyze-result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imageBase64, mimeType: "image/jpeg" }),
  });
const authorized = vi.fn(async () => ({
  headers: { "Access-Control-Allow-Origin": "https://ogunadc.com" },
  body: { imageBase64, mimeType: "image/jpeg" },
}));

describe("Supabase result analysis", () => {
  it("preserves clear printed counts and refuses to turn unreadable votes into zeros", () => {
    expect(
      validateResult({
        ...result,
        number_of_voters_on_register: "1,200",
        number_of_spoiled_ballot_papers: "NIL",
        political_party_results: [{ party: " ADC ", votes_in_figures: "78" }],
      }),
    ).toMatchObject({
      number_of_voters_on_register: 1200,
      number_of_spoiled_ballot_papers: 0,
      total_votes_cast: 80,
      political_party_results: [{ party: "ADC", votes_in_figures: 78 }],
    });
    expect(() =>
      validateResult({
        ...result,
        political_party_results: [{ party: "ADC", votes_in_figures: null }],
      }),
    ).toThrow(/party vote entries/);
  });

  it("reports unreadable counts separately from an OpenAI outage", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      Response.json({
        output: [
          {
            content: [
              {
                type: "output_text",
                text: JSON.stringify({ ...result, number_of_valid_votes: null }),
              },
            ],
          },
        ],
      }),
    );
    const handler = createAnalyzeResultHandler(authorized, () => "openai", fetcher as typeof fetch);
    const response = await handler(request());
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      reason: "unreadable_result",
      error: expect.stringContaining("valid votes"),
    });
  });

  it("returns scanned values even when the assignment lookup fails", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(result) }] }],
      }),
    );
    const handler = createAnalyzeResultHandler(
      authorized,
      () => "openai",
      fetcher as typeof fetch,
      async () => {
        throw new Error("synthetic lookup failure");
      },
    );
    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      results: { number_of_valid_votes: 78 },
      form_review: [{ kind: "unverified", field: "polling_unit" }],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("returns scan results with a non-blocking side-by-side code difference", async () => {
    const form = {
      ...result,
      polling_unit_code: "024-08-07-024",
      election_title: "2023 GOVERNORSHIP ELECTION",
      state: "LAGOS",
      registration_area: "ADO/LANGBASA/BADORE",
    };
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        output: [{ content: [{ type: "output_text", text: JSON.stringify(form) }] }],
      }),
    );
    const handler = createAnalyzeResultHandler(
      authorized,
      () => "test",
      fetcher as typeof fetch,
      async (_, scanned) => reviewCe8aAssignment(scanned, "governorship", "24-08-07-023"),
    );
    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      results: {
        polling_unit_code: form.polling_unit_code,
        election_title: form.election_title,
        state: form.state,
        registration_area: form.registration_area,
      },
      form_review: [
        {
          kind: "mismatch",
          field: "polling_unit",
          message: "Scanned code: 24-08-07-024. Assigned code: 24-08-07-023.",
        },
      ],
    });
  });

  it("rejects unauthorized and invalid image requests before provider calls", async () => {
    const fetcher = vi.fn();
    const denied = createAnalyzeResultHandler(
      async () => new Response(null, { status: 401 }),
      () => "test-key",
      fetcher as typeof fetch,
    );
    expect((await denied(request())).status).toBe(401);
    const invalid = createAnalyzeResultHandler(
      async () => ({
        headers: {},
        body: {
          imageBase64: "invalid",
          mimeType: "image/jpeg",
        },
      }),
      () => "test-key",
      fetcher as typeof fetch,
    );
    expect((await invalid(request())).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
    expect(validImage(imageBase64, "image/jpeg")).toBe(true);
    expect(() => validateResult({ ...result, number_of_valid_votes: null })).toThrow();
  });

  it("uses only OpenAI without storing the response", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          output: [{ content: [{ type: "output_text", text: JSON.stringify(result) }] }],
        }),
        { status: 200 },
      ),
    );
    const handler = createAnalyzeResultHandler(
      authorized,
      () => "test-openai",
      fetcher as typeof fetch,
    );
    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ai_used: "gpt-4.1",
      results: {
        number_of_valid_votes: 78,
        local_government: null,
      },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body.store).toBe(false);
    expect(body.input[0].content[1].type).toBe("input_image");
  });

  it.each([
    [401, 502],
    [429, 503],
    [500, 502],
  ])("reports OpenAI HTTP %s without calling another provider", async (upstreamStatus, status) => {
    const fetcher = vi.fn().mockResolvedValue(new Response("{}", { status: upstreamStatus }));
    const handler = createAnalyzeResultHandler(
      authorized,
      () => "test-openai",
      fetcher as typeof fetch,
    );
    const response = await handler(request());
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ reason: "openai_unavailable" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("https://api.openai.com/v1/responses");
  });
});
