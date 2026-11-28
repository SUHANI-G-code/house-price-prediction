"""Bengaluru house price dashboard (Flask).

Keep these next to app.py:
  Cleaned_data.csv   - the cleaned dataset from EDA.ipynb
  Ridge.pkl          - the pipeline saved at the end of Model.ipynb
Run:  python app.py   ->  http://127.0.0.1:5000
"""
import os
import pickle

import numpy as np
import pandas as pd
from flask import Flask, jsonify, render_template, request
from sklearn.model_selection import train_test_split

BASE = os.path.dirname(os.path.abspath(__file__))
CSV_PATH = os.path.join(BASE, "Cleaned_data.csv")
MODEL_PATH = os.path.join(BASE, "Ridge.pkl")

app = Flask(__name__)

# ---------------------------------------------------------------- data
raw = pd.read_csv(CSV_PATH)
df = raw.drop(columns=[c for c in raw.columns if c.startswith("Unnamed")]).copy()
df["price_per_sqft"] = df["price"] * 100000 / df["total_sqft"]

# "other" goes last in the dropdown
LOCATIONS = sorted(df["location"].unique(), key=lambda s: (s == "other", s.lower()))
_info = (df.groupby("location")
         .agg(n=("price", "size"), ppsf=("price_per_sqft", "median")))
LOC_INFO = [{"name": n, "n": int(_info.loc[n, "n"]), "ppsf": int(round(_info.loc[n, "ppsf"]))}
            for n in LOCATIONS]

# ---------------------------------------------------------------- model
model, MODEL_ERROR = None, None
try:
    with open(MODEL_PATH, "rb") as f:
        model = pickle.load(f)
except FileNotFoundError:
    MODEL_ERROR = "Ridge.pkl was not found. Copy it into the same folder as app.py."
except Exception as exc:  # corrupt file, sklearn version mismatch, ...
    MODEL_ERROR = f"Ridge.pkl could not be loaded: {exc}"

# Model.ipynb read the CSV without index_col=0, so the old row index may have
# been used as a feature ("Unnamed: 0"). If the pickle expects it, fill it.
INDEX_FILL = float(raw["Unnamed: 0"].median()) if "Unnamed: 0" in raw.columns else 0.0


def make_frame(rows: pd.DataFrame) -> pd.DataFrame:
    """Arrange columns exactly as the pipeline saw them during training."""
    cols = getattr(model, "feature_names_in_", None)
    if cols is None:
        return rows
    rows = rows.copy()
    for c in cols:
        if c not in rows.columns:
            rows[c] = INDEX_FILL
    return rows[list(cols)]


def evaluate_model():
    """R2 and typical error on the same 20% hold-out used in Model.ipynb."""
    if model is None:
        return None
    try:
        X, y = raw.drop(columns=["price"]), raw["price"]
        _, X_test, _, y_test = train_test_split(X, y, test_size=0.2, random_state=0)
        pred = model.predict(make_frame(X_test))
        ss_res = float(((y_test - pred) ** 2).sum())
        ss_tot = float(((y_test - y_test.mean()) ** 2).sum())
        return {"r2": 1 - ss_res / ss_tot,
                "mae": float(np.abs(y_test - pred).mean())}
    except Exception:
        return None


METRICS = evaluate_model()


# ---------------------------------------------------------------- stats
def build_stats():
    named = df[df["location"] != "other"]
    by_loc = (named.groupby("location")
              .agg(ppsf=("price_per_sqft", "median"), n=("price", "size"))
              .query("n >= 10").sort_values("ppsf", ascending=False).head(10))

    edges = list(range(0, 301, 25)) + [np.inf]
    labels = [f"{a}-{b}" for a, b in zip(edges[:-2], edges[1:-1])] + ["300+"]
    counts = pd.cut(df["price"], bins=edges, labels=labels, right=False).value_counts(sort=False)

    sample = df[(df.total_sqft <= 5000) & (df.price <= 500)].sample(
        min(700, len(df)), random_state=1)
    groups = {}
    for key, part in sample.assign(g=sample.bhk.clip(upper=4)).groupby("g"):
        name = "4+ BHK" if key == 4 else f"{key} BHK"
        groups[name] = [{"x": float(r.total_sqft), "y": float(r.price)}
                        for r in part.itertuples()]

    bhk = (df.groupby("bhk").agg(price=("price", "median"), n=("price", "size"))
           .query("n >= 10").reset_index())

    return {
        "kpis": {
            "homes": int(len(df)),
            "locations": int(df.loc[df.location != "other", "location"].nunique()),
            "median_price": float(df.price.median()),
            "median_ppsf": float(df.price_per_sqft.median()),
        },
        "metrics": METRICS,
        "top_locations": {"labels": by_loc.index.tolist(),
                          "values": [round(v) for v in by_loc.ppsf]},
        "histogram": {"labels": labels, "values": [int(v) for v in counts]},
        "scatter": groups,
        "bhk": {"labels": [f"{b} BHK" for b in bhk.bhk],
                "values": [float(v) for v in bhk.price],
                "counts": [int(v) for v in bhk.n]},
    }


STATS = build_stats()


# ---------------------------------------------------------------- helpers
def listing(row, ref):
    """One real listing from the dataset, with its gap to the reference price."""
    return {"location": row.location, "sqft": float(row.total_sqft),
            "bhk": int(row.bhk), "bath": int(row.bath),
            "price": float(row.price), "per_sqft": float(row.price_per_sqft),
            "delta": float(row.price - ref)}


def similar_here(location, sqft, bhk, bath, ref, n=6):
    """Real homes in the same area, closest in size to the one described."""
    here = df[df.location == location]
    cand = here[here.bhk == bhk]
    if len(cand) < 4:
        cand = here[(here.bhk - bhk).abs() <= 1]
    if cand.empty:
        cand = here
    dist = (cand.total_sqft - sqft).abs() / sqft + 0.15 * (cand.bath - bath).abs()
    top = (cand.assign(d=dist).sort_values("d")
           .drop_duplicates(subset=["total_sqft", "bath", "price"]).head(n))
    return [listing(r, ref) for r in top.itertuples()]


def alternatives(location, sqft, bhk, budget, n=6):
    """Homes in other areas with the same BHK, near the budget and similar size."""
    pool = df[(df.location != location) & (df.location != "other") & (df.bhk == bhk)]
    found = pool.iloc[0:0]
    for price_tol, sqft_tol in [(.12, .30), (.20, .45), (.30, .60)]:
        found = pool[pool.price.between(budget * (1 - price_tol), budget * (1 + price_tol))
                     & ((pool.total_sqft - sqft).abs() / sqft <= sqft_tol)]
        if found.location.nunique() >= 4:
            break
    if found.empty:
        return []
    d = (found.price - budget).abs() / budget + (found.total_sqft - sqft).abs() / sqft
    top = (found.assign(d=d).sort_values("d")
           .drop_duplicates("location").head(n))
    return [listing(r, budget) for r in top.itertuples()]


# ---------------------------------------------------------------- routes
@app.get("/")
def index():
    return render_template("index.html", loc_info=LOC_INFO, model_error=MODEL_ERROR)


@app.get("/api/stats")
def stats():
    return jsonify(STATS)


@app.post("/api/predict")
def predict():
    if model is None:
        return jsonify(error=MODEL_ERROR), 503

    body = request.get_json(silent=True) or {}
    try:
        location = str(body["location"]).strip()
        sqft = float(body["total_sqft"])
        bath = int(body["bath"])
        bhk = int(body["bhk"])
    except (KeyError, TypeError, ValueError):
        return jsonify(error="Please fill in every field with a valid number."), 400

    budget_raw = body.get("budget")
    budget = None
    if budget_raw not in (None, ""):
        try:
            budget = float(budget_raw)
        except (TypeError, ValueError):
            return jsonify(error="Budget should be a number in lakh."), 400
        if not 5 <= budget <= 5000:
            return jsonify(error="Budget should be between 5 and 5,000 lakh."), 400

    if location not in LOCATIONS:
        return jsonify(error="Pick a location from the list."), 400
    if not 300 <= sqft <= 15000:
        return jsonify(error="Area should be between 300 and 15,000 sq ft."), 400
    if not 1 <= bhk <= 11 or not 1 <= bath <= 10:
        return jsonify(error="Bedrooms (1-11) or bathrooms (1-10) are out of range."), 400
    if sqft / bhk < 300:
        return jsonify(error="That is under 300 sq ft per bedroom, which the model was "
                             "not trained on. Increase the area or reduce the bedrooms."), 422

    frame = make_frame(pd.DataFrame([{
        "location": location, "total_sqft": sqft, "bath": bath, "bhk": bhk}]))
    price = float(model.predict(frame)[0])
    if price <= 0:
        return jsonify(error="These details are outside what the model learned from. "
                             "Try a different size or number of rooms."), 422

    here = df[df.location == location]
    same = here[here.bhk == bhk]
    if len(same) >= 8:
        peers, label = same, f"{bhk} BHK in {location}"
    else:
        peers, label = here, f"any size in {location}"
    q = peers.price.quantile([.1, .25, .5, .75, .9])

    mae = METRICS["mae"] if METRICS else price * 0.1
    ref = budget if budget is not None else price

    return jsonify({
        "input": {"location": location, "sqft": sqft, "bhk": bhk, "bath": bath},
        "price": price,
        "low": max(price - mae, 0.0),
        "high": price + mae,
        "per_sqft": price * 100000 / sqft,
        "area_ppsf": float(here.price_per_sqft.median()),
        "mae": METRICS["mae"] if METRICS else None,
        "budget": {"value": float(ref), "custom": budget is not None},
        "peers": {"label": label, "n": int(len(peers)),
                  "q10": float(q[.1]), "q25": float(q[.25]), "median": float(q[.5]),
                  "q75": float(q[.75]), "q90": float(q[.9]),
                  "percentile": float((peers.price < price).mean() * 100)},
        "similar": similar_here(location, sqft, bhk, bath, ref),
        "alternatives": alternatives(location, sqft, bhk, ref),
        "area_points": [{"x": float(r.total_sqft), "y": float(r.price), "b": int(r.bhk)}
                        for r in here.head(400).itertuples()],
    })


if __name__ == "__main__":
    app.run(debug=True)
