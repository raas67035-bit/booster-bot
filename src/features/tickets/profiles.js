const CATEGORIES = Object.freeze({
  support: "Supporto", bug: "Bug", partnership: "Partnership", other: "Altro",
});
function profile(cfg, key) {
  if (!Object.hasOwn(CATEGORIES, key)) return null;
  const own = cfg.profiles?.[key] || {};
  return { key, label: CATEGORIES[key], staffRoleId: own.staffRoleId || cfg.staffRoleId,
    categoryId: own.categoryId || cfg.categoryId, questions: Array.isArray(own.questions) ? own.questions : [],
    revision: Number.isSafeInteger(own.revision) ? own.revision : 0 };
}
function validQuestions(questions) {
  return Array.isArray(questions) && questions.length <= 5 &&
    questions.every(q => typeof q === "string" && q.trim().length > 0 && q.length <= 45);
}
module.exports = { CATEGORIES, profile, validQuestions };
