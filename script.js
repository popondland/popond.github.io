const form = document.querySelector("#prediction-form");
const screenshotInput = document.querySelector("#screenshot");
const budgetInput = document.querySelector("#budget");
const previewWrap = document.querySelector("#preview-wrap");
const previewImage = document.querySelector("#preview-image");
const formError = document.querySelector("#form-error");
const emptyState = document.querySelector("#empty-state");
const loadingState = document.querySelector("#loading-state");
const resultRoot = document.querySelector("#result");
const agentCards = Array.from(document.querySelectorAll(".agent-card"));

const AGENT_STEPS = [
  "スクショ解析",
  "レース特定",
  "公開情報収集",
  "オッズ取得",
  "展開予想",
  "期待値・配分",
];

const SAMPLE_RACE = {
  venue: "岐阜",
  raceNumber: "1R",
  date: "2026年6月6日",
  title: "スピードチャンネル・スカパー杯 L級ガールズ一般",
  weather: "曇 20.0度 南東1.0m/s",
};

const RIDERS = [
  { number: 1, name: "高崎千賀", score: 47.06, mark: "", style: "両" },
  { number: 2, name: "佐々木綾", score: 48.88, mark: "○", style: "両" },
  { number: 3, name: "萩原瑞生", score: 46.64, mark: "", style: "追" },
  { number: 4, name: "金田舞夏", score: 47.91, mark: "×", style: "両" },
  { number: 5, name: "安東莉奈", score: 52.33, mark: "◎", style: "追" },
  { number: 6, name: "濱田芽生", score: 45.00, mark: "", style: "両" },
  { number: 7, name: "小林真矢香", score: 48.82, mark: "△", style: "両" },
];

const MARK_BOOST = {
  "◎": 0.62,
  "○": 0.26,
  "△": 0.16,
  "×": 0.12,
  "": 0,
};

const MARKET_WEIGHTS = {
  1: 0.78,
  2: 1.62,
  3: 0.72,
  4: 0.84,
  5: 3.34,
  6: 0.34,
  7: 1.72,
};

screenshotInput.addEventListener("change", () => {
  const file = screenshotInput.files[0];

  if (!file) {
    previewImage.removeAttribute("src");
    previewWrap.classList.add("hidden");
    return;
  }

  previewImage.src = URL.createObjectURL(file);
  previewWrap.classList.remove("hidden");
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  formError.textContent = "";

  const file = screenshotInput.files[0];
  const budget = Number(budgetInput.value);

  if (!file) {
    formError.textContent = "スクリーンショットを選択してください。";
    return;
  }

  if (!Number.isFinite(budget) || budget < 100 || budget % 100 !== 0) {
    formError.textContent = "予算は100円以上、100円単位で入力してください。";
    return;
  }

  setLoading(true);

  try {
    const [prediction] = await Promise.all([
      getPrediction(file, budget),
      runAgentProgress(),
    ]);

    renderPrediction(prediction);
  } catch (error) {
    formError.textContent = error.message || "分析に失敗しました。";
    resultRoot.classList.add("hidden");
    emptyState.classList.remove("hidden");
  } finally {
    setLoading(false);
    resetAgentProgress();
  }
});

async function getPrediction(file, budget) {
  const backendPrediction = await requestBackendPrediction(file, budget);

  if (backendPrediction) {
    return backendPrediction;
  }

  return buildLocalPrediction(budget);
}

async function requestBackendPrediction(file, budget) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 3500);
  const payload = new FormData();
  payload.append("screenshot", file);
  payload.append("budget", String(budget));

  try {
    const response = await fetch("/api/predict", {
      method: "POST",
      body: payload,
      signal: controller.signal,
    });

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch (error) {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

function buildLocalPrediction(budget) {
  const candidates = [
    ...buildTrioCandidates(),
    ...buildExactaCandidates(),
    ...buildTrifectaCandidates(),
  ].sort((a, b) => b.expectedValue - a.expectedValue);

  const qualified = candidates
    .filter(isQualifiedCandidate)
    .slice(0, 10);

  const recommendations = allocateBudget(qualified, budget);
  const recommendedTotal = recommendations.reduce((sum, item) => sum + item.stake, 0);
  const skippedBudget = budget - recommendedTotal;

  return {
    source: "local-demo",
    race: SAMPLE_RACE,
    budget,
    recommendedTotal,
    skippedBudget,
    conclusion: makeConclusion(recommendedTotal, budget),
    recommendations,
    topCandidates: candidates.slice(0, 12),
    agents: AGENT_STEPS,
    rationale: [
      "5番は競走得点が最上位で中心評価。ただし市場人気も集まりやすいため、低配当の本命決着は期待値で除外します。",
      "2番と7番は相手候補として安定評価。4番は印と得点の割に人気が抑えられる想定なら、3着内の妙味候補になります。",
      "回収率重視のため、3連複を主軸にし、2車単と3連単は期待値が残る場合のみ少額に絞ります。",
    ],
    risks: [
      "このブラウザMVPは公開オッズ取得API未接続時にサンプル推定で動きます。本番では直前オッズで再計算してください。",
      "ガールズ一般戦は位置取りのブレが大きく、人気上位でも展開不利で着外になるリスクがあります。",
      "期待値は推定確率に依存するため、的中や利益を保証するものではありません。",
    ],
  };
}

function buildTrioCandidates() {
  const combos = combinations(RIDERS, 3);

  return combos.map((combo) => {
    const probability = trioProbability(combo, riderWeight);
    const marketProbability = trioProbability(combo, marketWeight);
    const odds = oddsFromMarketProbability(marketProbability, 0.78, 1.3, 130);

    return toCandidate("3連複", combo.map((rider) => rider.number), probability, odds);
  });
}

function buildExactaCandidates() {
  const candidates = [];

  RIDERS.forEach((first) => {
    RIDERS.forEach((second) => {
      if (first.number === second.number) {
        return;
      }

      const probability = exactaProbability(first, second, riderWeight);
      const marketProbability = exactaProbability(first, second, marketWeight);
      const odds = oddsFromMarketProbability(marketProbability, 0.74, 1.6, 180);

      candidates.push(toCandidate("2車単", [first.number, second.number], probability, odds));
    });
  });

  return candidates;
}

function buildTrifectaCandidates() {
  const candidates = [];
  const probableRiders = RIDERS.filter((rider) => rider.number !== 6);

  probableRiders.forEach((first) => {
    probableRiders.forEach((second) => {
      probableRiders.forEach((third) => {
        const numbers = new Set([first.number, second.number, third.number]);

        if (numbers.size !== 3) {
          return;
        }

        const probability = orderProbability([first, second, third], riderWeight);
        const marketProbability = orderProbability([first, second, third], marketWeight);
        const odds = oddsFromMarketProbability(marketProbability, 0.72, 3.0, 260);

        candidates.push(toCandidate("3連単", [first.number, second.number, third.number], probability, odds));
      });
    });
  });

  return candidates;
}

function allocateBudget(candidates, budget) {
  if (candidates.length === 0) {
    return [];
  }

  const maxInvestment = Math.floor(Math.min(budget, budget * 0.55) / 100) * 100;

  if (maxInvestment < 100) {
    return [];
  }

  const weights = candidates.map((candidate) => {
    const typeFactor = candidate.type === "3連複" ? 1 : candidate.type === "2車単" ? 0.62 : 0.36;
    const edge = Math.max(0, candidate.expectedValue - 1.05);
    return edge * candidate.confidence * typeFactor;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);

  if (totalWeight <= 0) {
    return [];
  }

  let recommendations = candidates
    .map((candidate, index) => ({
      ...candidate,
      stake: roundToHundred((maxInvestment * weights[index]) / totalWeight),
    }))
    .filter((candidate) => candidate.stake >= 100);

  recommendations = recommendations.slice(0, 8);

  while (sumStake(recommendations) > maxInvestment) {
    const smallest = recommendations.reduce((targetIndex, item, index) => {
      return item.stake < recommendations[targetIndex].stake ? index : targetIndex;
    }, 0);
    recommendations[smallest].stake -= 100;
    recommendations = recommendations.filter((item) => item.stake >= 100);
  }

  return recommendations;
}

function toCandidate(type, numbers, probability, odds) {
  const expectedValue = probability * odds;

  return {
    type,
    numbers,
    label: `${type} ${numbers.join("-")}`,
    probability,
    odds,
    expectedValue,
    confidence: confidenceFor(type, probability, expectedValue),
  };
}

function riderWeight(rider) {
  const scoreBase = Math.max(0.28, (rider.score - 44.2) / 3.2);
  const markBoost = MARK_BOOST[rider.mark] || 0;
  const styleBoost = rider.style === "追" ? 0.05 : 0.02;

  return scoreBase + markBoost + styleBoost;
}

function marketWeight(rider) {
  return MARKET_WEIGHTS[rider.number];
}

function orderProbability(order, weightGetter) {
  let remaining = RIDERS.slice();
  let probability = 1;

  order.forEach((rider) => {
    const total = remaining.reduce((sum, item) => sum + weightGetter(item), 0);
    probability *= weightGetter(rider) / total;
    remaining = remaining.filter((item) => item.number !== rider.number);
  });

  return probability;
}

function exactaProbability(first, second, weightGetter) {
  return orderProbability([first, second], weightGetter);
}

function trioProbability(combo, weightGetter) {
  return permutations(combo).reduce((sum, order) => sum + orderProbability(order, weightGetter), 0);
}

function oddsFromMarketProbability(probability, payoutRate, minimum, maximum) {
  if (probability <= 0) {
    return maximum;
  }

  const odds = payoutRate / probability;
  return Math.min(maximum, Math.max(minimum, Math.round(odds * 10) / 10));
}

function confidenceFor(type, probability, expectedValue) {
  const typePenalty = type === "3連単" ? 0.72 : type === "2車単" ? 0.86 : 1;
  const probabilityFactor = Math.min(1, probability / minimumProbability(type));
  const edgeFactor = Math.min(1, Math.max(0.4, (expectedValue - 1) / 0.45));

  return typePenalty * probabilityFactor * edgeFactor;
}

function isQualifiedCandidate(candidate) {
  if (candidate.type === "3連単") {
    return candidate.expectedValue >= 1.2 && candidate.probability >= minimumProbability(candidate.type);
  }

  if (candidate.type === "2車単") {
    return candidate.expectedValue >= 1.15 && candidate.probability >= minimumProbability(candidate.type);
  }

  return candidate.expectedValue >= 1.1 && candidate.probability >= minimumProbability(candidate.type);
}

function minimumProbability(type) {
  if (type === "3連単") {
    return 0.006;
  }

  if (type === "2車単") {
    return 0.012;
  }

  return 0.018;
}

function combinations(items, size) {
  if (size === 0) {
    return [[]];
  }

  if (items.length < size) {
    return [];
  }

  const [first, ...rest] = items;
  const withFirst = combinations(rest, size - 1).map((combo) => [first, ...combo]);
  const withoutFirst = combinations(rest, size);

  return [...withFirst, ...withoutFirst];
}

function permutations(items) {
  if (items.length <= 1) {
    return [items];
  }

  return items.flatMap((item, index) => {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    return permutations(rest).map((order) => [item, ...order]);
  });
}

function roundToHundred(value) {
  return Math.round(value / 100) * 100;
}

function sumStake(items) {
  return items.reduce((sum, item) => sum + item.stake, 0);
}

function makeConclusion(recommendedTotal, budget) {
  if (recommendedTotal === 0) {
    return {
      tone: "skip",
      title: "結論: 見送り推奨",
      body: "厳しめの期待値基準を超える買い目がないため、このレースは購入非推奨です。",
    };
  }

  if (recommendedTotal <= budget * 0.3) {
    return {
      tone: "caution",
      title: "結論: 少額勝負推奨",
      body: "期待値が残る候補はありますが、全額投入するほどの優位性はありません。",
    };
  }

  return {
    tone: "positive",
    title: "結論: 絞って購入候補あり",
    body: "3連複を中心に、期待値が基準を超えた買い目へ限定配分します。",
  };
}

async function runAgentProgress() {
  for (const [index] of AGENT_STEPS.entries()) {
    setActiveAgent(index);
    await delay(420);
  }
}

function setActiveAgent(index) {
  agentCards.forEach((card, cardIndex) => {
    card.classList.toggle("active", cardIndex === index);
  });
}

function resetAgentProgress() {
  agentCards.forEach((card) => card.classList.remove("active"));
}

function setLoading(isLoading) {
  loadingState.classList.toggle("hidden", !isLoading);
  if (isLoading) {
    emptyState.classList.add("hidden");
    resultRoot.classList.add("hidden");
  }
  form.querySelector("button[type='submit']").disabled = isLoading;
}

function renderPrediction(prediction) {
  const recommendations = prediction.recommendations || [];
  const topCandidates = prediction.topCandidates || [];
  const conclusion = prediction.conclusion || makeConclusion(prediction.recommendedTotal || 0, prediction.budget || 0);
  const isDemo = prediction.source === "local-demo";

  resultRoot.innerHTML = `
    <div class="recommendation ${escapeHtml(conclusion.tone)}">
      <strong>${escapeHtml(conclusion.title)}</strong>
      <p>${escapeHtml(conclusion.body)}</p>
    </div>

    <div class="result-summary">
      <div class="summary-card">
        <span>予算</span>
        <strong>${formatYen(prediction.budget)}</strong>
      </div>
      <div class="summary-card">
        <span>推奨投票額</span>
        <strong>${formatYen(prediction.recommendedTotal)}</strong>
      </div>
      <div class="summary-card">
        <span>見送り</span>
        <strong>${formatYen(prediction.skippedBudget)}</strong>
      </div>
    </div>

    ${isDemo ? `
      <div class="report-card">
        <h3>公開情報取得ステータス</h3>
        <p>この環境ではバックエンドの公開オッズ取得APIが未接続のため、サンプルスクショ相当のレース情報と推定オッズでMVP動作を表示しています。本番では <code>/api/predict</code> からOCR・Web取得・直前オッズを返す構成に差し替えます。</p>
      </div>
    ` : ""}

    <div class="report-card">
      <h3>対象レース</h3>
      <p>${escapeHtml(prediction.race.venue)} ${escapeHtml(prediction.race.raceNumber)} / ${escapeHtml(prediction.race.date)}<br>${escapeHtml(prediction.race.title)}<br>${escapeHtml(prediction.race.weather)}</p>
    </div>

    <div class="report-card">
      <h3>おすすめ買い目</h3>
      ${recommendations.length > 0 ? renderTicketList(recommendations) : "<p>期待値基準を満たす買い目がありません。</p>"}
    </div>

    <div class="report-card">
      <h3>期待値上位候補</h3>
      ${renderCandidateTable(topCandidates)}
    </div>

    <div class="report-card">
      <h3>根拠</h3>
      ${renderBullets(prediction.rationale || [])}
    </div>

    <div class="report-card">
      <h3>リスク</h3>
      ${renderBullets(prediction.risks || [])}
    </div>
  `;

  emptyState.classList.add("hidden");
  loadingState.classList.add("hidden");
  resultRoot.classList.remove("hidden");
}

function renderTicketList(items) {
  return `
    <ul class="ticket-list">
      ${items.map((item) => `
        <li>
          <span>
            ${escapeHtml(item.label)}
            <small>期待値 ${formatNumber(item.expectedValue)} / 推定的中率 ${formatPercent(item.probability)} / オッズ ${formatNumber(item.odds)}倍</small>
          </span>
          <strong>${formatYen(item.stake)}</strong>
        </li>
      `).join("")}
    </ul>
  `;
}

function renderCandidateTable(items) {
  if (!items.length) {
    return "<p>候補がありません。</p>";
  }

  return `
    <table class="candidate-table">
      <thead>
        <tr>
          <th>買い目</th>
          <th>推定的中率</th>
          <th>オッズ</th>
          <th>期待値</th>
          <th>判定</th>
        </tr>
      </thead>
      <tbody>
        ${items.map((item) => `
          <tr>
            <td>${escapeHtml(item.label)}</td>
            <td>${formatPercent(item.probability)}</td>
            <td>${formatNumber(item.odds)}倍</td>
            <td>${formatNumber(item.expectedValue)}</td>
            <td>${renderJudgement(item)}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
}

function renderJudgement(item) {
  if (isQualifiedCandidate(item)) {
    return "購入候補";
  }

  if (item.expectedValue >= 1.1) {
    return "基準未満";
  }

  return "見送り";
}

function renderBullets(items) {
  if (!items.length) {
    return "<p>情報がありません。</p>";
  }

  return `
    <ul>
      ${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
    </ul>
  `;
}

function formatYen(value) {
  return `${Number(value || 0).toLocaleString("ja-JP")}円`;
}

function formatPercent(value) {
  return `${(Number(value || 0) * 100).toFixed(1)}%`;
}

function formatNumber(value) {
  return Number(value || 0).toFixed(2);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function delay(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}
