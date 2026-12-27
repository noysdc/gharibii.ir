(function () {
  "use strict";
  var input = document.getElementById("magazine-search");
  var results = document.getElementById("magazine-search-results");
  var clear = document.getElementById("magazine-search-clear");
  var dataNode = document.getElementById("magazine-search-data");
  if (!input || !results || !dataNode) return;

  var articles = [];
  try {
    var parsed = JSON.parse(dataNode.textContent || "[]");
    articles = Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    results.hidden = false;
    results.textContent = "جست‌وجو فعلاً در دسترس نیست؛ لطفاً صفحه را دوباره بارگذاری کنید.";
    return;
  }

  var filterButtons = Array.prototype.slice.call(document.querySelectorAll("[data-magazine-filter]"));
  var magazineCards = Array.prototype.slice.call(document.querySelectorAll(".magazine-card[data-section]"));
  var activeFilter = "all";

  function applyFilter() {
    magazineCards.forEach(function (card) {
      card.hidden = activeFilter !== "all" && card.getAttribute("data-section") !== activeFilter;
    });
    filterButtons.forEach(function (button) {
      var active = button.getAttribute("data-magazine-filter") === activeFilter;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
  filterButtons.forEach(function (button) {
    button.addEventListener("click", function () {
      activeFilter = button.getAttribute("data-magazine-filter") || "all";
      applyFilter();
    });
  });

  function normalize(value) {
    return String(value || "")
      .toLocaleLowerCase("fa")
      .replace(/[\u064A\u0649]/g, "ی")
      .replace(/[\u0643]/g, "ک")
      .replace(/[\u200c\u200f\u200e]/g, " ")
      .replace(/[\sـ]+/g, " ")
      .trim();
  }

  function excerpt(article) {
    var raw = article.description || article.excerpt || article.content || "";
    var box = document.createElement("div");
    box.innerHTML = raw;
    return (box.textContent || "").replace(/\s+/g, " ").trim().slice(0, 170);
  }

  function makeCard(article) {
    var item = document.createElement("article");
    item.className = "magazine-search-result";
    var title = document.createElement("a");
    title.className = "magazine-search-result-title";
    title.href = article.url || "#";
    title.textContent = article.title || "مقالهٔ بدون عنوان";
    var desc = document.createElement("p");
    desc.textContent = excerpt(article);
    var meta = document.createElement("span");
    meta.className = "magazine-search-result-category";
    meta.textContent = article.category || "مجلهٔ غریبی";
    item.appendChild(meta);
    item.appendChild(title);
    item.appendChild(desc);
    return item;
  }

  function render() {
    var query = normalize(input.value);
    clear.hidden = !query;
    results.replaceChildren();
    if (!query) {
      results.hidden = true;
      return;
    }
    var terms = query.split(" ").filter(Boolean);
    var matches = articles.filter(function (article) {
      var haystack = normalize([
        article.title, article.description, article.excerpt,
        article.category, article.tags, article.content
      ].join(" "));
      return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
    }).slice(0, 12);

    results.hidden = false;
    if (!matches.length) {
      var empty = document.createElement("p");
      empty.className = "magazine-search-empty";
      empty.textContent = "مطلبی با این عبارت پیدا نشد. نام شخصیت یا موضوع دیگری را امتحان کن.";
      results.appendChild(empty);
      return;
    }
    var count = document.createElement("p");
    count.className = "magazine-search-count";
    count.textContent = matches.length + " نتیجه";
    results.appendChild(count);
    matches.forEach(function (article) { results.appendChild(makeCard(article)); });
  }

  applyFilter();
  input.addEventListener("input", render);
  clear.addEventListener("click", function () {
    input.value = "";
    render();
    input.focus();
  });
})();