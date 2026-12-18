"""brevo-catalog: call Brevo using only the catalog."""
from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .catalog import find_root, load_catalog


@dataclass
class CliDeps:
    """Things tests replace: where the repo is, and (added later) the vault, HTTP and model clients, terminal input."""
    root: Callable[[], Path] = field(default=find_root)


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="brevo-catalog", description=__doc__)
    p.add_argument("--product", default="brevo")
    sub = p.add_subparsers(dest="cmd", required=True)
    ls = sub.add_parser("list", help="list catalog actions")
    ls.add_argument("--visibility", choices=["public", "private", "both"])
    ls.add_argument("--verb")
    return p


def _list(args: argparse.Namespace, deps: CliDeps) -> int:
    cat = load_catalog(deps.root(), args.product)
    for a in cat.actions:
        if args.visibility and a["visibility"] != args.visibility:
            continue
        if args.verb and a["verb"] != args.verb:
            continue
        print(f"{a['id']}\t{a['visibility']}\t{a['verb']}\t{a['name']}")
    return 0


def main(argv: list[str] | None = None, deps: CliDeps | None = None) -> int:
    args = _parser().parse_args(argv)
    deps = deps or CliDeps()
    handlers = {"list": _list}
    return handlers[args.cmd](args, deps)


def entry() -> None:
    sys.exit(main())
