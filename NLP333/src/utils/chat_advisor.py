"""Trợ lý tham vấn pháp lý (rule-based) dùng chung cho các giao diện.

Logic được tách ra từ trang "Trợ lý tham vấn" của app Streamlit để API (Vercel)
có thể dùng lại mà không phụ thuộc vào Streamlit.
"""
from ..retrieval.legal_kb import LegalKnowledgeBase
from ..retrieval.reranker import HybridLegalReranker


def answer_legal_question(query: str, domain: str = "rental") -> str:
    """Trả lời câu hỏi pháp lý dựa trên cơ sở tri thức đóng kín (BM25 + Dense + RRF)."""
    kb = LegalKnowledgeBase(contract_type=domain)
    reranker = HybridLegalReranker(kb.get_all_rules())
    relevant_rules = reranker.retrieve_and_rerank(query, top_k=2)

    if relevant_rules:
        top_rule = relevant_rules[0]["rule"]
        citations_str = f"căn cứ theo {top_rule.legal_basis} ({top_rule.statutory_citation})"
    else:
        citations_str = "căn cứ theo các nguyên tắc chung của Bộ luật Dân sự 2015"

    answer = (
        f"Dạ chào bạn, **theo tôi được biết và {citations_str}**:\n\n"
        "- **Về vấn đề bạn đang băn khoăn:** Pháp luật Việt Nam luôn tôn trọng nguyên tắc bình đẳng, "
        "thiện chí và bảo vệ quyền có chỗ ở / quyền làm việc hợp pháp của công dân. "
    )

    q_lower = query.lower()
    if any(kw in q_lower for kw in ["đuổi", "chấm dứt", "2h", "trước hạn", "lấy nhà", "đòi nhà"]):
        answer += (
            "Bên cho thuê không được quyền đơn phương lấy lại nhà tùy tiện hoặc ép dọn đi gấp trong 2 giờ. "
            "Theo Khoản 4 Điều 172 Luật Nhà ở 2023, việc chấm dứt hợp đồng phải thông báo trước bằng văn bản "
            "tối thiểu **30 ngày**.\n\n"
            "💡 **Khuyến nghị đàm phán:** *'Dạ theo em tìm hiểu thì thời hạn báo trước theo luật định là 30 ngày, "
            "em xin phép hai bên cùng phối hợp thu xếp thời gian hợp lý để tránh ảnh hưởng đôi bên ạ.'*"
        )
    elif "cọc" in q_lower:
        answer += (
            "Theo Điều 328 BLDS 2015, tiền cọc mang tính chất bảo đảm thực hiện hợp đồng. "
            "Khi hợp đồng kết thúc đúng thỏa thuận hoặc bên cho thuê vi phạm, tiền cọc phải hoàn trả **100%**. "
            "Mọi điều khoản tịch thu cọc vô điều kiện đều có nguy cơ vô hiệu."
        )
    else:
        answer += (
            "Đối với vấn đề này, nếu trong hợp đồng có điều khoản ràng buộc bất lợi hoặc mập mờ, "
            "bạn có quyền đề xuất ký kết thêm Phụ lục thỏa thuận để làm rõ quyền và nghĩa vụ song phương "
            "trên tinh thần hài hòa."
        )

    return answer
