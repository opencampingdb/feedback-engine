import { describe, expect, it } from "vitest";
import { namesPlace, otherTown, sameName, townNamed } from "../src/names.js";

const NSW = new Set(["NSW"]);

describe("namesPlace", () => {
  it("names a place spelled another way", () => {
    expect(namesPlace("Free camping at Lake Ewlyamartup, east of Katanning", "Lake Ewelymartup")).toBe(true);
    expect(namesPlace("The riverbend campground is open", "Riverbend Camping Area")).toBe(true);
  });
  it("does not name another place of the same kind", () => {
    expect(namesPlace("Mill Creek Campground", "Mason Creek Campground")).toBe(false);
    expect(namesPlace("A caravan park and camping ground", "Riverbend Caravan Park")).toBe(false);
    expect(namesPlace("Mason runs the shop. There are toilets by the big road, and further on is a creek", "Mason Creek Campground")).toBe(false);
  });
  it("needs the whole name when it is only a town's", () => {
    expect(namesPlace("Things to do in Katanning", "Katanning Caravan Park", ["Katanning"])).toBe(false);
    expect(namesPlace("Katanning Caravan Park has powered sites", "Katanning Caravan Park", ["Katanning"])).toBe(true);
  });
  it("never takes a name that could be any place", () => {
    for (const name of ["Camping Area", "Free Camp", "Caravan Park"]) expect(namesPlace(`The ${name} has toilets`, name)).toBe(false);
  });
  it("sameName compares the words that set a name apart", () => {
    expect(sameName("Riverbend Caravan Park", "Riverbend Holiday Park")).toBe(true);
    expect(sameName("Riverbend North", "Riverbend South")).toBe(false);
    expect(sameName("Rest Area", "Rest Area")).toBe(true);
    expect(sameName("Rest Area", "Camping Area")).toBe(false);
  });
});

describe("townNamed", () => {
  it("finds the pin's town, outside the place's own name", () => {
    expect(townNamed("Diamond Beach Holiday Park, 1 Example Pde, Diamond Beach NSW 2430", "Diamond Beach Holiday Park", ["Diamond Beach"], NSW)).toBe("Diamond Beach");
    expect(townNamed("Welcome to Diamond Beach Holiday Park", "Diamond Beach Holiday Park", ["Diamond Beach"], NSW)).toBeNull();
  });
  it("turns down another town, and the same town name in another state", () => {
    expect(townNamed("Near Gloucester", "Riverbend", ["Richmond"], NSW)).toBeNull();
    expect(townNamed("Bridge St, Richmond TAS 7025", "Riverbend", ["Richmond"], NSW)).toBeNull();
    expect(townNamed("Richmond, Tasmania", "Riverbend", ["Richmond"], NSW)).toBeNull();
    expect(townNamed("Richmonds best", "Riverbend", ["Richmond"], NSW)).toBeNull();
  });
  it("does not take a street, a council or a direction from the town for the town", () => {
    for (const text of ["12 Riverbend Road, Farville", "Riverbend Shire Council", "60 km from Riverbend", "Not in Riverbend", "South Riverbend"]) {
      expect(townNamed(text, "Mason Creek", ["Riverbend"], NSW)).toBeNull();
    }
    expect(townNamed("12 Riverbend Road, Riverbend", "Mason Creek", ["Riverbend"], NSW)).toBe("Riverbend");
  });
  it("otherTown finds another town, but not a street named after one", () => {
    const elsewhere = new Set(["farville", "port far"]);
    expect(otherTown("Mason Creek, Port Far NSW", "Mason Creek", elsewhere)).toBe("port far");
    expect(otherTown("1 Farville Road, Riverbend", "Mason Creek", elsewhere)).toBeNull();
    expect(otherTown("Riverbend, 40 km north of Farville", "Mason Creek", elsewhere)).toBeNull();
    expect(otherTown("camp sites for sale", "Mason Creek", new Set(["sale"]))).toBeNull();
    expect(otherTown("Farville, South Australia", "Mason Creek", elsewhere)).toBe("farville");
    expect(townNamed("Creek Road, Riverbend, South Australia 5341", "Mason Creek", ["Riverbend"], new Set(["SA"]))).toBe("Riverbend");
  });
});
