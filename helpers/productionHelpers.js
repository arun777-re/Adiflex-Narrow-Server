

// =====================================================
// PRODUCTION CYCLE HELPER
// =====================================================

export const generateNextCycleId = ({
  soNo,
  skucode,
  currentCycleId = null
}) => {
console.log("coming skucode:....",skucode)

  if (!soNo) {
    throw new Error("SO No is required");
  }

  if (!skucode) {
    throw new Error("SKU Code is required");
  }

  // ==========================================
  // FIRST PRODUCTION CYCLE
  // ==========================================

  if (!currentCycleId) {
    return `${soNo}-${skucode}-C1`;
  }

  // ==========================================
  // NEXT PRODUCTION CYCLE
  // ==========================================

  const cycleMatch =
    String(currentCycleId).match(/-C(\d+)$/);

  if (!cycleMatch) {
    throw new Error(
      `Invalid Production Cycle ID: ${currentCycleId}`
    );
  }

  const currentCycleNumber =
    Number(cycleMatch[1]);

  const nextCycleNumber =
    currentCycleNumber + 1;

  return `${soNo}-${skucode}-C${nextCycleNumber}`;
};






