from collections import Counter
from statistics import median

import pandas as pd
import xgboost

from train_salary_model import FEATURES, MODELS, build_rows, load, plain, split_users, train

REPORT_PATH = MODELS / "shap_report.txt"
DEMO_USERS = [("high", "sim135"), ("medium", "sim153"), ("low", "sim110")]
TOLERANCE = 0.0001


def contributions(model, X):
    values = model.get_booster().predict(xgboost.DMatrix(X), pred_contribs=True)
    return pd.DataFrame(values, columns=list(X.columns) + ["base"], index=X.index)


def top_reasons(row_contribs, n=2):
    values = row_contribs.drop("base", errors="ignore")
    up = [(f, float(v)) for f, v in values.sort_values(ascending=False).items() if v > 0][:n]
    down = [(f, float(v)) for f, v in values.sort_values().items() if v < 0][:n]
    return up, down


def data_and_models():
    sms, months, persona, _, _ = load()
    df = build_rows(sms, months, persona)
    split = split_users(persona)
    fit_users = set(split["train"]) - set(split["calibration"])
    fallback = float(median(df.loc[df.user_id.isin(fit_users), "pre_payday_balance_pct"].dropna()))
    df = df.fillna({"pre_payday_balance_pct": fallback})
    fit = df[df.user_id.isin(fit_users)]
    test = df[df.user_id.isin(split["test"])].reset_index(drop=True)
    models = train(fit[list(FEATURES)].astype(float), fit["y"])
    return test, models["XGBoost"], models["EBM"]


def name(feature):
    return FEATURES[feature][0]


def report(test, xgb, ebm):
    X = test[list(FEATURES)].astype(float)
    shap = contributions(xgb, X)
    L = ["SHAP EXPLANATIONS FOR THE XGBOOST SALARY MODEL (T-17)", "=" * 54,
         f"Test users: {test.user_id.nunique()}, rows (user-months): {len(test)}.", ""]

    L += ["a) GLOBAL IMPORTANCE: mean |SHAP value| (log-odds) over the test rows, biggest first"]
    for f, v in shap.drop(columns="base").abs().mean().sort_values(ascending=False).items():
        L.append(f"  {v:6.3f}  {name(f)}")

    L += ["", "b) THE APP'S DEMO USERS (their last test month)"]
    probs = xgb.predict_proba(X)[:, 1]
    for label, user in DEMO_USERS:
        rows = test.index[test.user_id == user]
        if not len(rows):
            L.append(f"  {label} ({user}): not in the test rows")
            continue
        i = rows[-1]
        up, down = top_reasons(shap.loc[i])
        L.append(f"  {label} — {user}, end of {test.month[i]}: probability salary on time next month {probs[i]:.1%}")
        L += [f"    + {name(f)} = {plain(f, test.at[i, f])}  ({v:+.2f})" for f, v in up]
        L += [f"    − {name(f)} = {plain(f, test.at[i, f])}  ({v:+.2f})" for f, v in down]

    L += ["", "c) AGREEMENT WITH THE EBM: is the strongest reason (biggest |value|) the same feature?"]
    ebm_terms = pd.DataFrame(ebm.eval_terms(X), columns=list(FEATURES), index=X.index)
    shap_top = shap.drop(columns="base").abs().idxmax(axis=1)
    ebm_top = ebm_terms.abs().idxmax(axis=1)
    agree = (shap_top == ebm_top).mean()
    L.append(f"  Same strongest reason in {agree:.1%} of the {len(X)} test rows.")
    wrong = Counter(zip(shap_top[shap_top != ebm_top], ebm_top[shap_top != ebm_top])).most_common(3)
    L += [f"  {n:4} rows: SHAP says '{name(s)}', EBM says '{name(e)}'" for (s, e), n in wrong]

    L += ["", "d) SHAP SUMS CHECK: SHAP values + base = XGBoost log-odds (within 0.0001)"]
    gap = (shap.sum(axis=1) - xgb.predict(X, output_margin=True)).abs()
    bad = gap[gap > TOLERANCE]
    L.append("  SHAP sums check: passed" if bad.empty else
             f"  SHAP sums check: FAILED in {len(bad)} rows, e.g. rows {list(bad.index[:5])}")
    return "\n".join(L) + "\n"


def main():
    text = report(*data_and_models())
    REPORT_PATH.write_text(text, encoding="utf-8")
    print(text)
    print(f"Saved {REPORT_PATH.name} in backend/models/")


if __name__ == "__main__":
    main()
