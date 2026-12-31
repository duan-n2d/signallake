import argparse
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from .core import AS_OF, answer, build, generate, write_artifact

def main():
    p=argparse.ArgumentParser(description="SignalLake local synthetic warehouse")
    p.add_argument("--as-of",default=AS_OF)
    p.add_argument("--output", help="Artifact path. Defaults to data/artifacts/demo.json for builds only.")
    p.add_argument("--database",default=None,help="Optional disposable local SQLite snapshot")
    p.add_argument("--question", help="Print a workbench trace using local Node.js. Add --output to also save it.")
    a=p.parse_args()
    if a.database:
        Path(a.database).parent.mkdir(parents=True,exist_ok=True)
        with closing(sqlite3.connect(a.database)) as db:
            artifact=build(generate(),a.as_of,db)
    else:
        artifact=build(generate(),a.as_of)
    if a.question is not None:
        artifact["trace"]=answer(artifact,a.question)
        if a.output:
            write_artifact(a.output,artifact)
        print(json.dumps(artifact["trace"], indent=2))
        return
    write_artifact(a.output or "data/artifacts/demo.json",artifact)
    print(json.dumps({"snapshot":artifact["snapshot"],"metrics":artifact["metrics"],"quality":artifact["quality"]["status"]},indent=2))
if __name__=="__main__":
    main()
