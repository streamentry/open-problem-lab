const form = document.querySelector(".filter");
const input = form.querySelector("input");
const found = form.querySelector("#found");
const fields = [...document.querySelectorAll(".field")];
function apply() {
  const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const field of fields) {
    const rows = [...field.querySelectorAll("li")];
    for (const row of rows)
      row.hidden = !terms.every((term) => row.dataset.text.includes(term));
    const visible = rows.filter((row) => !row.hidden).length;
    field.hidden = visible === 0;
    shown += visible;
  }
  found.textContent = terms.length
    ? `${shown} ${shown === 1 ? "problem" : "problems"} found`
    : "";
}
form.hidden = false;
form.addEventListener("submit", (event) => event.preventDefault());
input.addEventListener("input", apply);
apply();
