import json
import os
from pymongo import ReplaceOne

from db_mongo import (
    get_db,
    ensure_indexes,
    seed_admin_user,
)


def seed_all():
    root = os.path.dirname(os.path.abspath(__file__))
    all_q_path = os.path.join(root, "json", "all_questions.json")
    if not os.path.exists(all_q_path):
        raise FileNotFoundError(f"Missing {all_q_path}; run build_index.py first.")

    with open(all_q_path, "r", encoding="utf-8") as f:
        index_data = json.load(f)

    questions = index_data.get("questions", [])
    papers_map = {}
    for q in questions:
        pid = q.get("paper")
        if not pid:
            continue
        if pid not in papers_map:
            papers_map[pid] = {
                "paper_id": pid,
                "year": q.get("year"),
                "slot": q.get("slot"),
                "question_count": 0,
                "answered_count": 0,
                "total_marks": 0,
            }
        p = papers_map[pid]
        p["question_count"] += 1
        if q.get("answer"):
            p["answered_count"] += 1
        p["total_marks"] += q.get("marks", 1)
    papers = list(papers_map.values())

    db = get_db()
    ensure_indexes(db)

    if papers:
        p_ops = [
            ReplaceOne({"paper_id": p["paper_id"]}, p, upsert=True)
            for p in papers
        ]
        db.papers.bulk_write(p_ops, ordered=False)
        # Clean out stale papers if any
        valid_pids = [p["paper_id"] for p in papers]
        db.papers.delete_many({"paper_id": {"$nin": valid_pids}})

    if questions:
        q_ops = [
            ReplaceOne({"id": q["id"]}, q, upsert=True)
            for q in questions
        ]
        db.questions.bulk_write(q_ops, ordered=False)
        valid_qids = [q["id"] for q in questions]
        db.questions.delete_many({"id": {"$nin": valid_qids}})

    act_path = os.path.join(root, "data", "user_activity.json")
    admin_id = seed_admin_user(db, activity_json_path=act_path)

    print(
        f"MongoDB Seed Complete ({db.name}): "
        f"papers={db.papers.count_documents({})}, "
        f"questions={db.questions.count_documents({})}, "
        f"users={db.users.count_documents({})}, "
        f"user_activity={db.user_activity.count_documents({})}"
    )
    print(f"DB Admin user_id: {admin_id or 'None (manage directly in MongoDB users collection)'}")


if __name__ == "__main__":
    seed_all()
