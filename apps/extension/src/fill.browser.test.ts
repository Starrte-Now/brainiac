import { expect, it } from "vite-plus/test";

import { fillPage } from "./fill.ts";

// A date box empties itself on text it can't hold, a styled radio hides the real one, and a label around a dropdown
// holds its options' text: only a real browser does all three, and the extension once called such a page filled.
const PORTAL = `<style>.hidden { position: absolute; opacity: 0; }</style><form>
<label>Surname * <input name="surname"></label>
<label>Date of birth * <input type="date" name="born"></label>
<label>Employed since <input type="month" name="since"></label>
<fieldset><legend>Sex *</legend><label><input type="radio" name="sex" value="F"> female</label><label><input type="radio" name="sex" value="M"> male</label></fieldset>
<fieldset><legend>Do you hold a residence permit?</legend><input class="hidden" type="radio" name="permit" id="yes" value="y"><label for="yes">Yes</label><input class="hidden" type="radio" name="permit" id="no" value="n"><label for="no">No</label></fieldset>
<label>Degree <select name="degree"><option></option><option value="b">Bachelor</option><option value="m">Master</option></select></label>
<label><input type="checkbox" name="full_time"> I work full time</label>
<label>Monthly pay in BDT <input type="number" name="pay"></label>
<label>Years abroad <input type="number" name="abroad"></label></form>`;

it("fills every kind of field a portal has, and calls none filled that stayed empty", () => {
  document.body.innerHTML = PORTAL;
  const fields = Object.entries({
    Surname: "Karim",
    "Date of birth": "14.03.2001",
    "Employed since": "11/2025",
    Sex: "female",
    "Do you hold a residence permit?": "No",
    Degree: "Bachelor",
    "I work full time": "Yes",
    "Monthly pay in BDT": "95000",
    "Years abroad": "half a year",
  }).map(([field, value]) => ({ field, value }));

  expect(fillPage(fields, location.href)).toEqual({
    filled: fields.map(({ field }) => field).filter((field) => field !== "Years abroad"),
    missing: ["Years abroad"],
  });
  const form = document.querySelector("form");
  expect(form && Object.fromEntries(new FormData(form))).toEqual({
    surname: "Karim",
    born: "2001-03-14",
    since: "2025-11",
    sex: "F",
    permit: "n",
    degree: "b",
    full_time: "on",
    pay: "95000",
    abroad: "",
  });
});
