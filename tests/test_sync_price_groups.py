import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import sync_price_groups as sync


def product(price=None, group=None, oos=False, raw=None):
    if raw is None and price is not None:
        raw = str(price)
    return {
        "path": Path("category/item.md"),
        "text": "---\nprice: " + (f'"{raw}"' if raw is not None else '""') +
                "\nprice_group: " + (f'"{group}"' if group else '""') +
                "\n---\nBody\n",
        "fm": "price: " + (f'"{raw}"' if raw is not None else '""') +
              "\nprice_group: " + (f'"{group}"' if group else '""'),
        "price_raw": raw, "price": sync.parse_price(raw),
        "group": group, "oos": oos,
    }


class PriceGroupSyncTests(unittest.TestCase):
    def test_parse_persian_digits(self):
        self.assertEqual(sync.parse_price("۵٬۹۹۸٬۰۰۰"), 5998000)

    def test_equal_individual_price_joins_existing_group(self):
        plan = sync.plan_sync([product(5998000)], {"tier_1": {"price": 5998000}})
        self.assertEqual(len(plan["changes"]), 1)
        self.assertIn('price_group: "tier_1"', plan["changes"][0][1])
        self.assertIn('price: ""', plan["changes"][0][1])

    def test_unique_price_stays_individual_and_stale_group_is_removed(self):
        plan = sync.plan_sync(
            [product(1298000, "tier_1")],
            {"tier_1": {"price": 5998000}},
        )
        self.assertEqual(len(plan["changes"]), 1)
        self.assertNotIn("price_group:", plan["changes"][0][1])
        self.assertIn('price: "1298000"', plan["changes"][0][1])

    def test_repeated_new_price_creates_one_group(self):
        plan = sync.plan_sync([product(777000), product(777000)], {})
        self.assertIn("p_777000", plan["new_groups"])
        self.assertEqual(plan["new_groups"]["p_777000"]["count"], 2)

    def test_duplicate_group_prices_are_ambiguous_and_untouched(self):
        plan = sync.plan_sync(
            [product(500000)],
            {"a": {"price": 500000}, "b": {"price": 500000}},
        )
        self.assertEqual(plan["changes"], [])
        self.assertEqual(plan["category_counts"]["ambiguous"], 1)

    def test_invalid_group_reference_is_not_silently_removed(self):
        plan = sync.plan_sync([product(900000, "missing")], {})
        self.assertEqual(plan["changes"], [])
        self.assertEqual(plan["category_counts"]["invalid_group"], 1)

    def test_zero_and_out_of_stock_are_preserved(self):
        plan = sync.plan_sync(
            [product(0), product(None, "out_of_stock"), product(123000, oos=True)],
            {"out_of_stock": {"out_of_stock": True, "price": 0}},
        )
        self.assertEqual(plan["changes"], [])
        self.assertEqual(plan["new_groups"], {})

    def test_valid_group_without_individual_price_is_kept(self):
        plan = sync.plan_sync([product(None, "tier_1")], {"tier_1": {"price": 400000}})
        self.assertEqual(plan["changes"], [])
        self.assertEqual(plan["membership"]["tier_1"], 1)


if __name__ == "__main__":
    unittest.main()
