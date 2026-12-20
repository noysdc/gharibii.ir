#!/usr/bin/env python3
"""Audit and safely synchronize product price groups.

Default mode is read-only. Use --apply to update product front matter and append
new groups. Existing group definitions are never deleted or renamed.
"""
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
PRODUCTS_DIR = ROOT / "_products"
GROUPS_FILE = ROOT / "_data" / "price_groups.yml"
MIN_COUNT = 2
FM_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n", re.S)
PRICE_RE = re.compile(r"^price:[ \t]*(.*?)[ \t]*$", re.M)


def field(fm, name):
    match = re.search(rf"^{re.escape(name)}:[ \t]*(.*?)[ \t]*$", fm, re.M)
    if not match:
        return None
    return match.group(1).strip().strip('"').strip("'")


def parse_price(raw):
    """Parse ASCII/Persian/Arabic numerals and common thousands separators."""
    if raw is None:
        return None
    raw = str(raw).translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789"))
    raw = re.sub(r"[,،٬\s]", "", raw)
    return int(raw) if raw.isdigit() else None


def load_groups(path=GROUPS_FILE):
    with Path(path).open(encoding="utf-8") as handle:
        data = yaml.safe_load(handle) or {}
    groups = data.get("groups", {})
    if not isinstance(groups, dict):
        raise ValueError("ساختار groups در price_groups.yml معتبر نیست")
    return groups


def read_products(root=PRODUCTS_DIR):
    items = []
    for md in sorted(Path(root).glob("*/*.md")):
        text = md.read_text(encoding="utf-8")
        match = FM_RE.match(text)
        if not match:
            continue
        fm = match.group(1)
        raw = field(fm, "price")
        items.append({
            "path": md, "text": text, "fm": fm,
            "price_raw": raw, "price": parse_price(raw),
            "group": field(fm, "price_group"),
            "oos": (field(fm, "out_of_stock") or "").lower() == "true",
        })
    return items


def replace_field(fm, name, value):
    """Set one scalar front-matter field without reserializing the YAML."""
    pattern = re.compile(rf"^{re.escape(name)}:[ \t]*.*$", re.M)
    line = f'{name}: "{value}"' if value is not None else f'{name}: ""'
    if pattern.search(fm):
        return pattern.sub(lambda _: line, fm, count=1)
    return fm.rstrip() + "\n" + line


def remove_field(fm, name):
    return re.sub(rf"^{re.escape(name)}:[ \t]*.*(?:\r?\n|$)", "", fm, flags=re.M)


def unique_group_index(groups):
    by_price = defaultdict(list)
    for key, group in groups.items():
        if not isinstance(group, dict) or group.get("out_of_stock"):
            continue
        price = parse_price(group.get("price"))
        if price is not None and price > 0:
            by_price[price].append(key)
    unique = {price: keys[0] for price, keys in by_price.items() if len(keys) == 1}
    ambiguous = {price: keys for price, keys in by_price.items() if len(keys) > 1}
    return unique, ambiguous


def plan_sync(products, groups):
    """Return a non-mutating plan plus complete membership/audit statistics."""
    price_to_key, ambiguous = unique_group_index(groups)
    counts = Counter()
    for product in products:
        if product["oos"] or product["group"] == "out_of_stock":
            continue
        if product["group"] and product["group"] not in groups:
            continue
        price = product["price"]
        if price is not None and price > 0 and price not in price_to_key and price not in ambiguous:
            counts[price] += 1

    new_groups = {}
    reserved = set(groups)
    for price, count in sorted(counts.items()):
        if count < MIN_COUNT:
            continue
        base = f"p_{price}"
        key, suffix = base, 2
        while key in reserved:
            key = f"{base}_{suffix}"
            suffix += 1
        reserved.add(key)
        new_groups[key] = {"price": price, "count": count}
        price_to_key[price] = key

    changes, issues = [], []
    membership = Counter()
    category_counts = Counter()
    for product in products:
        old_group = product["group"]
        price = product["price"]
        if product["oos"] or old_group == "out_of_stock":
            category_counts["out_of_stock"] += 1
            membership["out_of_stock"] += 1 if old_group == "out_of_stock" else 0
            continue

        if product["price_raw"] not in (None, "") and price is None:
            issues.append((product, "قیمت نامعتبر", product["price_raw"], old_group))
            category_counts["invalid_price"] += 1
            continue
        if product["price_raw"] not in (None, "") and price == 0:
            category_counts["manual_zero"] += 1
            continue

        if price is not None and price > 0:
            if old_group and old_group not in groups:
                issues.append((product, "شناسه گروه نامعتبر", price, old_group))
                category_counts["invalid_group"] += 1
                continue
            if price in ambiguous:
                issues.append((product, "چند گروه با قیمت یکسان", price, ambiguous[price]))
                category_counts["ambiguous"] += 1
                continue
            target = price_to_key.get(price)
            if target:
                new_fm = replace_field(product["fm"], "price", "")
                new_fm = replace_field(new_fm, "price_group", target)
                new_fm = remove_field(new_fm, "price_formatted")
                if new_fm != product["fm"]:
                    changes.append((product, new_fm, f"اتصال به {target}"))
                membership[target] += 1
                category_counts["grouped"] += 1
            else:
                new_fm = remove_field(product["fm"], "price_group") if old_group else product["fm"]
                if new_fm != product["fm"]:
                    changes.append((product, new_fm, "حذف اتصال گروه قدیمی؛ حفظ قیمت تکی"))
                category_counts["individual"] += 1
        elif old_group in groups:
            membership[old_group] += 1
            category_counts["grouped"] += 1
        elif old_group:
            issues.append((product, "شناسه گروه نامعتبر", price, old_group))
            category_counts["invalid_group"] += 1
        else:
            category_counts["no_price"] += 1

    for key, group in new_groups.items():
        membership[key] = counts[group["price"]]

    return {
        "changes": changes, "new_groups": new_groups, "issues": issues,
        "membership": membership, "category_counts": category_counts,
        "ambiguous": ambiguous, "total": len(products),
    }


def apply_plan(plan, groups_path=GROUPS_FILE):
    for product, new_fm, _reason in plan["changes"]:
        product["path"].write_text(product["text"].replace(product["fm"], new_fm, 1), encoding="utf-8")
    if plan["new_groups"]:
        with Path(groups_path).open("a", encoding="utf-8") as handle:
            for key, group in plan["new_groups"].items():
                handle.write(
                    f'\n  {key}:\n'
                    f'    label: "{group["count"]} محصول هم‌قیمت"\n'
                    f'    price: {group["price"]}\n'
                    f'    # old_price:\n'
                    f'    # badge: ""\n'
                )


def main():
    groups = load_groups()
    products = read_products()
    plan = plan_sync(products, groups)
    print(f"کل محصولات دارای front matter: {plan['total']}")
    for key in ("grouped", "individual", "manual_zero", "out_of_stock", "no_price", "invalid_price", "invalid_group", "ambiguous"):
        print(f"  {key}: {plan['category_counts'][key]}")
    print(f"گروه‌های فعلی: {len(groups)} | گروه‌های جدید پیشنهادی: {len(plan['new_groups'])}")
    for key, group in plan["new_groups"].items():
        print(f"  + {key}: {group['price']:,} تومان ({group['count']} محصول)")
    if plan["ambiguous"]:
        print("\n⚠ قیمت‌های دارای چند گروه؛ هیچ‌کدام خودکار انتخاب نمی‌شوند:")
        for price, keys in sorted(plan["ambiguous"].items()):
            print(f"  {price:,}: {', '.join(keys)}")
    if plan["changes"]:
        print("\nتغییرات پیشنهادی:")
        for product, _fm, reason in plan["changes"]:
            print(f"  ✓ {product['path'].relative_to(PRODUCTS_DIR)} — {reason}")
    if plan["issues"]:
        print("\nموارد نیازمند بررسی دستی:")
        for product, reason, price, group in plan["issues"]:
            print(f"  ⚠ {product['path'].relative_to(PRODUCTS_DIR)} — {reason}; price={price!r}; price_group={group!r}")
    print("\nاعضای واقعی گروه‌ها (پس از اعمال طرح):")
    for key in sorted(set(groups) | set(plan["new_groups"])):
        print(f"  {key}: {plan['membership'][key]}")

    if "--apply" in sys.argv:
        apply_plan(plan)
        print(f"\nاعمال شد: {len(plan['changes'])} محصول؛ {len(plan['new_groups'])} گروه جدید.")
    else:
        print(f"\nحالت گزارش؛ {len(plan['changes'])} محصول تغییر می‌کند. برای اعمال: --apply")


if __name__ == "__main__":
    main()
