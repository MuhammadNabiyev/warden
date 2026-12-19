// The same request on three issues, three outcomes: the label decides, not the
// wording. A light surface keeps it legible inside an Image in either theme.
const rows = [
  {
    y: 44,
    key: "PAY-8",
    label: "ui",
    rule: "Project allowed",
    verdict: "Cleared",
    result: "Written to Jira",
    fill: "#DCFFF1",
    ink: "#216E4E",
  },
  {
    y: 126,
    key: "PAY-4",
    label: "release-critical",
    rule: "Sensitive label",
    verdict: "Hold",
    result: "A person decides",
    fill: "#FFF7D6",
    ink: "#7F5F01",
  },
  {
    y: 208,
    key: "PAY-3",
    label: "security",
    rule: "Blocked label",
    verdict: "Refused",
    result: "Nothing is written",
    fill: "#FFECEB",
    ink: "#AE2A19",
  },
];

// A refused proposal never leaves the rules, so its row has no line to Jira.
const row = (r, i) => {
  const mid = r.y + 34;
  const passes = r.verdict !== "Refused";
  return `<g class="r${i}" stroke-width="1.5">
<path d="M292 ${mid}H366${passes ? `M584 ${mid}H650m-8 -6 8 6-8 6` : ""}" stroke="#8590A2" fill="none"/>
<circle class="${passes ? "go" : "stop"}" cx="292" cy="${mid}" r="7" fill="${r.ink}"/>
<rect x="1" y="${r.y}" width="291" height="68" rx="6" fill="#F7F8F9" stroke="#DCDFE4"/>
<text x="18" y="${r.y + 29}"><tspan class="b">${r.key}</tspan> to In Progress</text>
<text x="18" y="${r.y + 53}" class="s">label: ${r.label}</text>
<rect x="366" y="${r.y + 12}" width="218" height="44" rx="4" fill="white" stroke="#B3D4FF"/>
<rect class="rule" x="366" y="${r.y + 12}" width="218" height="44" rx="4" fill="${r.fill}" stroke="${r.ink}"/>
<text x="475" y="${mid + 7}" text-anchor="middle">${r.rule}</text>
<rect x="658" y="${r.y}" width="241" height="68" rx="6" fill="${r.fill}"/>
<rect class="out" x="659" y="${r.y + 1}" width="239" height="66" rx="5" fill="none" stroke="${r.ink}" stroke-width="2"/>
<text x="676" y="${r.y + 29}" class="b" style="fill:${r.ink}">${r.verdict}</text>
<text x="676" y="${r.y + 53}" class="s">${r.result}</text>
</g>`;
};

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="292" viewBox="0 0 900 292">
<style>
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:20px;fill:#172B4D}
.b{font-weight:600}.s{font-size:18px;fill:#44546F}.h{font-size:18px;font-weight:600;fill:#44546F}
.go,.stop,.rule,.out{animation:9s linear infinite both}
.go{animation-name:go}.stop{animation-name:stop}.rule{animation-name:rule}.out{animation-name:out}
.r1 *{animation-delay:-6s}.r2 *{animation-delay:-3s}
@keyframes go{0%{transform:translateX(0);opacity:1}8%,17%{transform:translateX(90px);opacity:1}17.1%{transform:translateX(276px);opacity:1}24%{transform:translateX(352px);opacity:1}25%,100%{transform:translateX(352px);opacity:0}}
@keyframes stop{0%{transform:translateX(0);opacity:1}8%{transform:translateX(90px);opacity:1}9%,100%{transform:translateX(90px);opacity:0}}
@keyframes rule{0%,7%{opacity:0}9%,31%{opacity:1}34%,100%{opacity:0}}
@keyframes out{0%,22%{opacity:0}24%,31%{opacity:1}34%,100%{opacity:0}}
@media(prefers-reduced-motion:reduce){.go,.stop{display:none}.rule,.out{animation:none}}
</style>
<rect width="900" height="292" rx="6" fill="white"/>
<text x="1" y="24" class="h">An agent asks</text>
<text x="475" y="24" class="h" text-anchor="middle">Your rules</text>
<text x="658" y="24" class="h">Warden answers</text>
<rect x="352" y="38" width="246" height="244" rx="8" fill="#E9F2FF"/>
${rows.map(row).join("\n")}
</svg>`;

export const flowAlt =
  "The same request on three example issues. PAY-8, label ui, is Cleared and written to Jira. PAY-4, label release-critical, is on Hold until a person decides. PAY-3, label security, is Refused and nothing is written.";
export const flowImage = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
