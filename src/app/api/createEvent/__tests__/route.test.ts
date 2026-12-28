/** @jest-environment node */
import { NextRequest } from "next/server";
import { POST } from "../route";
jest.mock("@/lib/emailService", () => ({ emailService: { sendEmail: jest.fn().mockResolvedValue(undefined) } }));
jest.mock("@/lib/emailTemplate", () => ({ generateEmailTemplate: jest.fn().mockReturnValue({ html: "", subject: "" }) }));
jest.mock("@/lib/logger", () => ({
  logger: {
    generateRequestId: () => "test",
    withContext: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  },
}));

const ORIGINAL_ENV = { ...process.env };
beforeEach(() => {
  Object.assign(process.env, {
    GOOGLE_KEY: "test", KATIE_LAT: "39", KATIE_LONG: "-77", RECAPTCHA_V3_SECRET_KEY: "test",
    AUTOMATION_SERVICE_URL: "https://automation.example", AUTOMATION_SHARED_SECRET: "test",
    QSTASH_URL: "https://queue.example", QSTASH_TOKEN: "test",
  });
});
afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  jest.restoreAllMocks();
});

function request(staleFee = 0) {
  return new NextRequest("http://localhost/api/createEvent", {
    method: "POST",
    body: JSON.stringify({
      email: "test@example.com", address: "123 Example Road, Baltimore, MD",
      captchaToken: "test", travelFee: staleFee, travelFeeStatus: "calculated",
    }),
  });
}

function fetchMock(route: () => Promise<unknown>) {
  const mock = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("recaptcha")) return { ok: true, json: async () => ({ success: true, score: 0.9 }) };
    if (url.includes("routes.googleapis.com")) return route();
    if (url.includes("queue.example")) return { ok: true, status: 200 };
    throw new Error("Unexpected fetch");
  });
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}
function payload(mock: jest.Mock) {
  const queueCall = mock.mock.calls.find(([url]) => url.includes("queue.example"));
  return JSON.parse(queueCall![1].body);
}
test.each([[20, 0], [40, 10], [60, 40]])("calculates the manually entered address at %i miles ($%i) instead of trusting the browser", async (miles, expectedFee) => {
  const mock = fetchMock(async () => ({ ok: true, json: async () => ({ routes: [{ distanceMeters: miles * 1609.344 }] }) }));
  expect((await POST(request())).status).toBe(201);
  expect(payload(mock)).toMatchObject({ travelFee: expectedFee, travelFeeStatus: "calculated" });
  const routeCall = mock.mock.calls.find(([url]) => url.includes("routes.googleapis.com"));
  expect(JSON.parse(routeCall![1]!.body as string).destination).toEqual({ address: "123 Example Road, Baltimore, MD" });
});
test("ignores an arbitrarily inflated browser quote", async () => {
  const mock = fetchMock(async () => ({ ok: true, json: async () => ({ routes: [{ distanceMeters: 40 * 1609.344 }] }) }));
  expect((await POST(request(9999))).status).toBe(201);
  expect(payload(mock)).toMatchObject({ travelFee: 10, travelFeeStatus: "calculated" });
});
test("preserves booking and requests review if Routes fails", async () => {
  const mock = fetchMock(async () => ({ ok: false, status: 503 }));
  expect((await POST(request())).status).toBe(201);
  expect(payload(mock)).toMatchObject({ travelFee: null, travelFeeStatus: "needs_review" });
});
test("preserves booking and requests review on a timed-out route", async () => {
  const mock = fetchMock(async () => { throw new DOMException("Timed out", "TimeoutError"); });
  expect((await POST(request())).status).toBe(201);
  expect(payload(mock)).toMatchObject({ travelFee: null, travelFeeStatus: "needs_review" });
});
test("does not interpret unknown tolls as free", async () => {
  const mock = fetchMock(async () => ({ ok: true, json: async () => ({ routes: [{ distanceMeters: 16093, travelAdvisory: { tollInfo: {} } }] }) }));
  expect((await POST(request())).status).toBe(201);
  expect(payload(mock)).toMatchObject({ travelFee: null, travelFeeStatus: "needs_review" });
});
