# V2 roadmap

2026-12-29. From the [capability matrix](SATURN_VS_MADAR_CAPABILITY_MATRIX.md). An arrow means "needs".

```mermaid
flowchart LR
  R[Release approved and live] --> A[1 Call queue]
  A --> B[2 Honest results]
  A --> D[4 Waiting for whom, filtered export, bulk preview]
  R --> C[3 Handover proof, sellable stock]
  X[Bosta explains its statement] --> E[5 Payouts]
  E --> F[6 Cash boxes, supplier balances]
  R --> E
```

| Phase | What | Finished when |
| --- | --- | --- |
| 1 | Call queue with cancel reasons | **Built on this branch** |
| 2 | Support replies are really sent or say they are not; the empty automation engine is hidden; one line per failed sync in the morning report | No screen reports success for something that did not happen |
| 3 | Handover sheet with parcels and signature; one meaning for "waiting" stock | Every parcel given to the courier has a record, and waiting goods no longer lower sellable stock |
| 4 | Problems say who they wait for; exports follow the filter; bulk changes show a preview | A person can see what will happen before it does |
| 5 | Courier payouts matched to statements | Blocked: the meaning of Bosta's COD column is unknown |
| 6 | Cash boxes, month close, supplier balances | After 5 |

Deferred: assignment rules, several couriers, courier rules, bundles, undoing a sync. Rejected: more order statuses, a rule builder, order upload by file, default courier fees, deleting stuck orders, a social inbox.
