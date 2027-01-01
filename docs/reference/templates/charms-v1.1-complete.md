---
status: stable
last_reviewed: 2027-01-01
owner: '@raphaelfh'
---

# CHARMS template (v1.1)

The global extraction template for prediction-model studies: template id
`000c0000-0000-0000-0000-000000000001`, version 1.1.0, 14 sections and
79 fields. The seed is the source: `seed_charms` in
[`backend/app/seed.py`](../../../backend/app/seed.py). The wider CHARMS +
Multimodal template is `seed_charms_mm`, same file.

Source: [CHARMS checklist](https://journals.plos.org/plosmedicine/article/file?id=10.1371/journal.pmed.1001744&type=printable)
and its [2023 update](https://bmcmedresmethodol.biomedcentral.com/articles/10.1186/s12874-023-01849-0).

## Sections

CHARMS separates what is true of the **study** (one record per article) from
what is true of each **prediction model** the article evaluates. Study sections
sit at the root. The model sections sit under `prediction_models`, an entry
group: each model is one entry with its own copy of them.

```text
CHARMS 1.1.0
├── source_of_data               one    1 field
├── participants                 one    9 fields
├── outcome_to_be_predicted      one    7 fields
├── candidate_predictors         one    6 fields
├── sample_size                  one    3 fields
├── missing_data                 one    2 fields
├── model_observations           one    2 fields
└── prediction_models            many   2 fields
    ├── model_development        one    3 fields
    ├── final_predictors         many   2 fields
    ├── model_performance        one   35 fields
    ├── model_validation         one    2 fields
    ├── model_results            one    4 fields
    └── model_interpretation     one    1 field
```

Structure is the parent link plus cardinality only; sections have no `role`
since migration 0069. `many` means an entry group, at any depth.

## Fields

- **Required** unless the notes say optional.
- Every field also accepts the "No information" answer (`allows_no_information`,
  on by default), so it is not listed as an option.
- *Not applicable* and *not evaluated* mark the fields that accept that answer
  as well ([ADR 0016](../../adr/0016-typed-absent-reason-marker.md)).

### Source of Data

`source_of_data` · CHARMS 1.1

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `data_source` | select | Prospective cohort, Retrospective cohort, Case-control, Case series, RCT, Registry |  |

### Participants

`participants` · CHARMS 2.1–2.8

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `recruitment_method` | select | Consecutive patients, Random sampling, Convenience sampling, Stratified sampling |  |
| `recruitment_dates` | text |  |  |
| `study_setting` | text |  |  |
| `study_sites_regions` | text |  |  |
| `study_sites_number` | number |  | unit: centers |
| `inclusion_criteria` | text |  |  |
| `exclusion_criteria` | text |  |  |
| `age_of_participants` | text |  |  |
| `participant_characteristics` | text |  | optional |

### Outcome to be Predicted

`outcome_to_be_predicted` · CHARMS 3.1–3.7

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `outcome` | text |  |  |
| `outcome_definition` | text |  |  |
| `same_outcome_definition` | select | Yes, No, Unclear |  |
| `type_of_outcome` | select | Single, Composite, Time-to-event |  |
| `outcome_assessed_blinded` | select | Yes, No, Unclear |  |
| `predictors_part_of_outcome` | select | Yes, No, Unclear |  |
| `time_of_outcome` | text |  |  |

### Candidate Predictors

`candidate_predictors` · CHARMS 4.1–4.6

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `number_of_candidates` | number |  | unit: predictors |
| `type_of_predictors` | text |  |  |
| `timing_of_measurement` | select | Pre-operative, Post-operative, At baseline, During follow-up |  |
| `predictors_definition_similar` | select | Yes, No, Unclear |  |
| `predictors_assessed_blinded` | select | Yes, No, Unclear |  |
| `handling_continuous` | select | Kept continuous, Categorized, Restricted cubic spline function |  |

### Sample Size

`sample_size` · CHARMS 5.1–5.3

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `number_of_participants` | number |  | unit: participants |
| `number_of_events` | number |  | unit: events |
| `epv_epp` | number |  | unit: events/variable |

### Missing Data

`missing_data` · CHARMS 6.1–6.2

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `participants_with_missing` | text |  |  |
| `handling_of_missing` | select | Complete case analysis, Multiple imputation, Single imputation |  |

### Observations

`model_observations` · CHARMS 12

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `data_extraction_process` | select | All information has been successfully registered, Some information missing, Extraction incomplete |  |
| `additional_information` | text |  |  |

### Prediction Models

`prediction_models` · CHARMS 0.5, 7.1

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `model_name` | text |  | names the entry |
| `modelling_method` | select | Logistic regression, Cox regression, Linear regression, Poisson regression, Random forest, Neural network, Support vector machine |  |

### Model Development

`model_development` · CHARMS 7

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `selection_method_candidates` | select | Based on univariable associations, Based on literature, All candidates, Clinical expertise |  |
| `selection_method_multivariable` | select | Backward elimination, Forward selection, Stepwise, LASSO, Ridge regression, Elastic net, Best subset |  |
| `shrinkage` | select | Yes, No |  |

### Final Predictors

`final_predictors`

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `predictor_name` | text |  | names the entry |
| `predictor_weight` | text |  |  |

### Performance

`model_performance` · CHARMS 8

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `calibration_plot` | select | Yes, No |  |
| `calibration_slope` | select | Yes, No |  |
| `calibration_slope_value` | number |  | optional |
| `calibration_slope_ci` | text |  | optional |
| `calibration_in_large` | select | Yes, No |  |
| `calibration_in_large_value` | number |  | optional |
| `calibration_in_large_ci` | text |  | optional |
| `hosmer_lemeshow` | select | Yes, No |  |
| `hosmer_lemeshow_p_value` | text |  | optional |
| `calibration_other` | select | Yes, No |  |
| `calibration_other_specify` | text |  | optional |
| `c_statistic` | select | Yes, No |  |
| `c_statistic_value` | number |  | optional |
| `c_statistic_ci` | text |  | optional |
| `d_statistic` | select | Yes, No |  |
| `d_statistic_value` | number |  | optional |
| `d_statistic_ci` | text |  | optional |
| `auc_graph` | select | Yes, No |  |
| `log_rank_test` | select | Yes, No | not applicable |
| `log_rank_test_p_value` | text |  | optional |
| `risk_group_curves` | select | Yes, No | not applicable |
| `discrimination_other` | select | Yes, No |  |
| `discrimination_other_specify` | text |  | optional |
| `r_squared` | select | Yes, No | not evaluated |
| `r_squared_value` | number |  | optional |
| `r_squared_ci` | text |  | optional |
| `r_squared_type` | text |  | optional |
| `brier_score` | select | Yes, No | not evaluated |
| `brier_score_value` | number |  | optional |
| `brier_score_ci` | text |  | optional |
| `overall_other` | select | Yes, No |  |
| `overall_other_specify` | text |  | optional |
| `dca` | select | Yes, No | not evaluated |
| `net_benefit` | select | Yes, No |  |
| `clinical_utility_other` | select | Yes, No |  |

### Validation

`model_validation` · CHARMS 9

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `validation_type` | select | Internal validation, External validation, Both, None |  |
| `validation_method` | select | Split-sample, Cross-validation, Bootstrap, Temporal validation, Geographical validation, Incremental value |  |

### Results

`model_results` · CHARMS 10

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `formula_or_score` | select | Yes, No |  |
| `predictor_weights_included` | select | Predictor weights, Regression coefficients, Both |  |
| `intercept_included` | select | Yes, No |  |
| `alternative_presentation` | select | Score system, Nomogram, Web calculator, Mobile app, None |  |

### Interpretation

`model_interpretation` · CHARMS 11

| Field | Type | Options | Notes |
| --- | --- | --- | --- |
| `interpretation` | text |  |  |

## Design choices

- **A confidence interval is its own text field** (`*_ci`) beside the number, so
  any format a paper uses fits.
- **`*_other_specify` fields exist only where the question is "other measures"**.
  The template's selects have no "Other" option; a manager can allow free text on one
  (`allow_other`) in the project's copy.

## Reading the values of one article

Instances point at the **project's** copy of the template, so resolve a section
through the instance, not through the global row. Values are per run:
`extraction_published_states` holds the canonical value of each
`(run, instance, field)` once consensus publishes it. A reviewer's value in
progress is the `extraction_reviewer_decisions` row that
`extraction_reviewer_states.current_decision_id` points at. At most one
extraction run is live per `(project, article, template)`.

```sql
-- The models of an article
SELECT ei.id, ei.label
FROM extraction_instances ei
JOIN extraction_entity_types et ON et.id = ei.entity_type_id
WHERE ei.article_id = '<article_id>'
  AND et.name = 'prediction_models'
ORDER BY ei.sort_order;

-- The published values of a model and its sections
SELECT f.name, f.label, ps.value, ps.version, ps.published_at
FROM extraction_published_states ps
JOIN extraction_fields f ON f.id = ps.field_id
JOIN extraction_instances ei ON ei.id = ps.instance_id
WHERE ps.run_id = '<run_id>'
  AND (ei.id = '<model_id>' OR ei.parent_instance_id = '<model_id>')
ORDER BY ei.sort_order, f.sort_order;
```
