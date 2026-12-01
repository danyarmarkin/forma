#let ink = rgb("#252235")
#let accent = rgb("#6850b6")
#let journal(series: "", issue: "", body) = {
  set document(title: "Атлас рельефа", author: "Forma")
  set page(paper: "a4", margin: (x: 19mm, top: 19mm, bottom: 17mm),
    footer: context {
      line(length: 100%, stroke: 0.45pt + rgb("#dedbe6"))
      v(1.5mm)
      text(8.5pt, fill: accent)[Полевой журнал #h(1fr) #counter(page).display("01")]
    })
  set text(font: "Libertinus Serif", lang: "ru", size: 13pt, fill: ink)
  set par(leading: 0.72em)
  set heading(numbering: (..nums) => if nums.pos().len() == 2 { numbering("01", nums.pos().last()) + h(5pt) })
  show heading.where(level: 1): it => block(above: 16pt, below: 10pt, text(size: 41pt, weight: "regular", it.body))
  show heading.where(level: 2): it => block(above: 16pt, below: 8pt, text(size: 17pt, weight: "bold", it))
  text(size: 10pt, fill: accent, weight: "bold", tracking: 1.1pt)[#upper(series) #h(1fr) #upper(issue)]
  v(-3pt)
  line(length: 100%, stroke: 0.8pt + accent)
  body
}
#let map-figure(path, caption: []) = block(width: 100%, above: 15pt, below: 5pt)[
  #image(path, width: 100%, alt: "Две вершины на модельной карте горизонталей")
  #v(0pt)
  #text(9pt, fill: rgb("#625a73"))[#text(fill: accent, weight: "bold")[Рис. 1] #h(4pt) #caption]
]
