import type { FactName, FactValue } from "@opencampingdb/feedback";
import { linksOn } from "@opencampingdb/apply/pages";
import { describe, expect, it } from "vitest";
import { compare, pageOf, quoted, quoteSettles, serviceOf } from "../src/evidence.js";

const page = (html: string) => pageOf("https://riverbend.example/", html);
const says = (fact: string, value: unknown, html: string, own = true) => compare(fact as FactName, value as FactValue, [page(html)], own).answer;

describe("compare", () => {
  it("catches a phone with two digits swapped", () => {
    const html = '<p>Call <a href="tel:+61890390000">08 9039 0000</a></p>';
    expect(says("phone", "+61890390000", html)).toBe("confirmed");
    expect(says("phone", "+61890930000", html)).toBe("contradicted");
  });
  it("does not contradict a phone by another kind of number, a page of many numbers, or another body's page", () => {
    expect(says("phone", "+61412000000", "<p>08 9039 0000</p>")).toBe("not_mentioned");
    expect(says("phone", "+61890930000", "<p>08 9039 0001, 08 9039 0002, 08 9039 0003</p>")).toBe("not_mentioned");
    expect(says("phone", "+61890930000", "<p>08 9039 0000</p>", false)).toBe("not_mentioned");
    expect(says("phone", "+61890930000", "<p>ABN 12 345 678 901</p>")).toBe("not_mentioned");
  });
  it("does not contradict a phone it shows without an area code, by a fax, a date or a price, or by one of many", () => {
    for (const html of ["<p>Phone 9039 0000 Fax (08) 9039 0001</p>", "<p>Fax: 08 9039 0001</p>", 'Fax: <a href="tel:0890390001">08 9039 0001</a>', "Fax number: 08 9039 0001", "08 9039 0001 (fax)", "08.9039.0001, 08.9039.0002, 08.9039.0003, 08 9039 0004", "<table><tr><td>08 9039 0001</td><td>08 9039 0002</td><td>08 9039 0003</td></tr></table>"]) {
      expect(says("phone", "+61890390000", html)).toBe("not_mentioned");
    }
    expect(says("phone", "1300 111 222", "<p>December 13 2026. Bond $1300.00</p>")).toBe("not_mentioned");
    expect(says("phone", "1300 111 222", "<p>Call 1300 111 333</p>")).toBe("contradicted");
    expect(says("phone", "131234", "<p>08 6131 2345</p>")).toBe("not_mentioned");
  });
  it("does not confirm a weekly price, a discount or a price either kind of site could have", () => {
    for (const text of ["Unpowered sites weekly $25", "Camping $25 off per night", "Camping voucher worth $25", "Camping sites upgrade $25 million grant", "Powered sites Unpowered sites $25 $40"]) {
      expect(says("charge", "25 AUD", `<p>${text}</p>`)).toBe("not_mentioned");
    }
  });
  it("confirms a price only for camping", () => {
    expect(says("charge", "25 AUD", "<p>Unpowered camp sites $25 a night</p>")).toBe("confirmed");
    expect(says("charge", "25 AUD", "<p>Kayak hire $25 per hour. Camp sites from $40 a night.</p>")).toBe("not_mentioned");
    expect(says("charge", "25 AUD", "<p>Camp sites $250 a night</p>")).toBe("not_mentioned");
    expect(says("charge", "25 AUD", "<p>Camp sites $25.50 a night</p>")).toBe("not_mentioned");
    expect(says("charge", "25 AUD", "<p>Powered caravan sites $25</p>")).toBe("not_mentioned");
    expect(says("charge_powered", "25 AUD", "<p>Powered caravan sites $25</p>")).toBe("confirmed");
    expect(says("charge_powered", "25 AUD", "<p>Unpowered sites $25</p>")).toBe("not_mentioned");
  });
});

describe("quoted", () => {
  it("needs the words to be on the page", () => {
    expect(quoted("Dogs are  welcome", "Our dogs are welcome here")).toBe(true);
    expect(quoted("dogs are not welcome", "Our dogs are welcome here")).toBe(false);
    expect(quoted("ogs are welc", "Our dogs are welcome here")).toBe(false);
    expect(quoted("", "x")).toBe(false);
  });
});

describe("quoteSettles", () => {
  const settles = (fact: string, value: unknown, answer: "confirmed" | "contradicted", quote: string) => quoteSettles(fact as FactName, value as FactValue, answer, quote);
  it("turns down words about something else, or that say the opposite", () => {
    expect(settles("toilets", true, "confirmed", "Clean toilets")).toBe("confirmed");
    expect(settles("toilets", true, "confirmed", "Dogs are welcome")).toBe("not_mentioned");
    expect(settles("toilets", true, "confirmed", "There are no toilets")).toBe("not_mentioned");
    expect(settles("toilets", true, "contradicted", "There are no toilets")).toBe("contradicted");
    expect(settles("toilets", true, "contradicted", "Clean toilets")).toBe("not_mentioned");
    expect(settles("pets", "yes", "contradicted", "No dogs")).toBe("contradicted");
    expect(settles("fee", false, "contradicted", "Camping fees apply")).toBe("contradicted");
    expect(settles("max_stay", "3d", "confirmed", "Stay up to 3 nights")).toBe("confirmed");
    expect(settles("max_stay", "3d", "confirmed", "Stay up to 7 nights")).toBe("not_mentioned");
    for (const quote of ["Toilets are closed permanently", "Toilets 2 km away", "Toilets: no", "There aren\u2019t any toilets"]) expect(settles("toilets", true, "confirmed", quote)).toBe("not_mentioned");
    expect(settles("swimming", true, "confirmed", "Never go swimming here")).toBe("not_mentioned");
    expect(settles("drinking_water", true, "confirmed", "Bring your own drinking water")).toBe("not_mentioned");
    expect(settles("max_stay", "3d", "contradicted", "Bookings open 90 days ahead")).toBe("not_mentioned");
    expect(settles("max_stay", "7d", "contradicted", "Stay up to 1 week")).toBe("not_mentioned");
    expect(settles("max_stay", "2w", "confirmed", "Maximum 14 nights")).toBe("confirmed");
    expect(settles("motorhomes", true, "contradicted", "Contact the shire")).toBe("not_mentioned");
    expect(settles("max_stay", "3d", "contradicted", "Stay up to 7 nights")).toBe("contradicted");
  });
});

describe("serviceOf", () => {
  it("reads the service each kind needs", () => {
    const stay = serviceOf("campground", "overnight")!;
    expect(stay.said("Camping is allowed for 3 nights")).toBe(true);
    expect(stay.said("No bookings needed for camping")).toBe(true);
    expect(stay.said("Camping is not permitted")).toBe(false);
    for (const quote of ["Camping isn\u2019t allowed here", "Camping fines apply", "Penalties for camping", "Overnight parking attracts a fine", "Visitors may stay for a picnic", "Stay on the marked path", "Our campaign", "Free camping ends in 2019"]) {
      expect(stay.said(quote), quote).toBe(false);
    }
    expect(stay.said("Day use picnic area")).toBe(false);
    expect(serviceOf("dump_point", "utility")!.said("RV dump point at the showground")).toBe(true);
    expect(serviceOf("dump_point", "utility")!.said("Camping sites")).toBe(false);
    expect(serviceOf("lookout", "attraction")).toBeNull();
  });
});

it("reads a page built to be slow in moments", () => {
  for (const piece of ["<", "<!--", "<svg ", "<a ", '<a href="a" ', "<script>", "1 ", "0(", "$25 ", "&"]) {
    const html = piece.repeat(Math.ceil(1_000_000 / piece.length));
    const started = performance.now();
    says("phone", "+61890390000", html);
    says("charge", "25 AUD", html);
    [...linksOn(html)];
    expect(performance.now() - started, piece).toBeLessThan(4000);
  }
});
