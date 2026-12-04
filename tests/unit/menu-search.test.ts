import { describe, expect, it } from "vitest";
import { searchMenu, wanted } from "@/lib/ordering/menu-search";

const MENU = [
  { title: "Tandoori Chicken", category: "From the Tandoori", description: "Chicken on the bone marinated in yoghurt and spices." },
  { title: "Tandoori Chicken Methi Masala (On the bone)", category: "Chef's Special Curries", description: "Grilled tandoori chicken with green chillies and methi leaves." },
  { title: "Tandoori Mixed Platter", category: "From the Tandoori", description: "Chicken tikka, lamb chops and seekh kebab." },
  { title: "Old Delhi Butter Chicken", category: "Chef's Special Curries", description: "Murgh makhani, tandoori chicken breasts in a tomato sauce." },
  { title: "Chicken Briyani", category: "Briyani - Non Veg", description: "Basmati rice with chicken." },
  { title: "Railway Lamb Curry", category: "Chef's Special Curries", description: "Lamb with masala, ground spices and baby potatoes." },
  { title: "Butter Naan", category: "Breads", description: null },
  { title: "Garlic Naan", category: "Breads", description: null },
  { title: "Mango Lassi", category: "Drinks", description: null },
];
const titles = (phrase: string) => searchMenu(phrase, MENU).map((r) => r.item.title);

describe("finding what a customer means on the menu", () => {
  it("keeps only the words that say what they want", () => {
    expect(wanted("I'd like to order 2 naans please, for pickup at 7pm")).toEqual(["naan"]);
  });

  it("a broad word finds everything it could be, names first", () => {
    expect(titles("chicken")).toEqual(["Chicken Briyani", "Old Delhi Butter Chicken", "Tandoori Chicken", "Tandoori Chicken Methi Masala (On the bone)", "Tandoori Mixed Platter"]);
  });

  it("a partial name finds the items that have it all, the whole phrase first", () => {
    expect(titles("tandoori chicken")).toEqual(["Tandoori Chicken", "Tandoori Chicken Methi Masala (On the bone)", "Old Delhi Butter Chicken", "Tandoori Mixed Platter"]);
    expect(titles("naans")).toEqual(["Butter Naan", "Garlic Naan"]);
    expect(titles("the methi masala")).toEqual(["Tandoori Chicken Methi Masala (On the bone)"]);
  });

  it("forgives small spelling mistakes, and reads descriptions", () => {
    expect(titles("butter chiken")[0]).toBe("Old Delhi Butter Chicken");
    expect(titles("lamb with potatoes")).toEqual(["Railway Lamb Curry"]);
  });

  it("finds nothing for what the business doesn't sell", () => {
    expect(titles("a t-shirt")).toEqual([]);
    expect(titles("sushi")).toEqual([]);
    expect(titles("please")).toEqual([]);
  });
});

describe("vegetarian and vegan requests", async () => {
  const { askedMeatFree, hasMeat } = await import("@/lib/ordering/menu-search");
  it("are recognised, and meat or fish never fits them", () => {
    expect(["something vegetarian", "vegan options", "a veggie curry", "meat-free please"].map(askedMeatFree)).toEqual([true, true, true, true]);
    expect(askedMeatFree("chicken")).toBe(false);
    expect([{ title: "Lamb Briyani" }, { title: "Keema Naan" }, { title: "Rara Gosht" }, { title: "Fish Pakora" }, { title: "Mixed Grill", description: "Chicken tikka and seekh kebab" }].map(hasMeat)).toEqual([true, true, true, true, true]);
    expect([{ title: "Vegetable Briyani" }, { title: "Paneer Tikka" }, { title: "Garlic Naan" }].map(hasMeat)).toEqual([false, false, false]);
  });
});
