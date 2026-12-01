#!/usr/bin/env python3
"""소소 가계부 계산 로직 자동 테스트 러너.

quickjs 엔진에 js/core.js 와 tests/tests.js 를 그대로 올려 실행합니다.
실행: python3 tests/run_tests.py
"""
import json
import os
import sys

try:
    import quickjs
except ImportError:  # pragma: no cover
    print("quickjs 가 없습니다: pip install quickjs", file=sys.stderr)
    sys.exit(2)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def load(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


def main():
    ctx = quickjs.Context()
    ctx.eval(load("js/core.js"))
    ctx.eval(load("tests/tests.js"))
    summary = json.loads(ctx.eval("JSON.stringify(__TEST_SUMMARY__)"))

    for item in summary["results"]:
        if item["ok"]:
            print(f"  ok   {item['name']}")
        else:
            print(f"  FAIL {item['name']}")
            print(f"         actual  : {item.get('actual')!r}")
            print(f"         expected: {item.get('expected')!r}")
    print("-" * 60)
    print(f"{summary['passed']} passed, {summary['failed']} failed, {summary['total']} total")
    return 0 if summary["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
