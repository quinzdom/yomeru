# Learning from simulated learners now, and real ones later

Yomeru has no users yet, so today we can only practise on invented learners. These notes cover three questions. Could a small neural network, trained on invented learners, do the guessing? How should real answers correct our word difficulties? What must we save from the first day? I read about twenty papers in December 2026, most of them in part.

## The short version

1. A neural network is not worth building as a fourth competitor. It buys speed we do not need, and it can be confidently wrong when real people differ from the simulation.
2. Real answers should correct word difficulties, but only by a method that works out each person's level at the same time. Counting "percent who knew it" is badly wrong when an app chooses the words.
3. From day one, save the chance that each card had of being picked.
4. A teaching plan that wins in one simulation often wins nothing with real students.

## Could a small network do the guessing?

Invent millions of learners, let a network practise on them, then ship it. [One paper](https://arxiv.org/html/2112.10510) showed that such a network can closely copy the kind of statistical model we plan to use, over 200 times faster than the usual ways of tuning one. [Another](https://arxiv.org/html/2506.07259) taught one network both to guess and to choose the next question.

Two things spoil it for us. First, the slow part is not slow here: in a quick timing on this Mac, the main calculation for 300 answers took about 12 thousandths of a second. On a standard test of human perception, the second network was about as accurate as an established method when it measured the easier quantities. Its gain was speed.

Second, reality differs from simulation. [Researchers studying reaction times](https://arxiv.org/html/2406.03154) trained a network on clean simulated data, then made 10% of the data unusually fast guesses. The gap between the network's answer and the correct calculation grew about tenfold, from 0.25 to 2.66. The network gives no warning by itself. Careless taps are our version of this.

There is also a trap: a network trained on the benchmark's invented learners could win by learning how we invent people.

One lesson is worth keeping: the first network considered many possible settings at once, not one best guess. We can do that directly, with six to twelve versions of our own model that vote.

## Correcting word difficulty from real answers

An app that picks suitable words shows hard words mostly to strong readers. So hard and easy words all end up near "half the people knew it". In a small test I ran on invented people: 1,000 words, 500 people, 60 answers each. The typical error of our starting guesses was about 0.8. Using the percentage who knew each word made it about 2.0. Estimating people and words together brought it down to about 0.45.

Chess-style ratings, which many learning apps use, have a subtler fault. When both sides are updated and the ratings choose the match, [the ratings slowly drift apart](https://pmc.ncbi.nlm.nih.gov/articles/PMC12784335/). In my test they did as well as the joint method with few answers and clearly worse with many. The authors note that real systems drift less, since they usually take smaller steps.

How many answers are needed? Fewer if words share what they teach us. Duolingo [found](https://research.duolingo.com/papers/mccarthy.emnlp21.pdf) that learning from features of its test items gave nearly its best results from about 450 test sessions. Treating every item separately needed at least 8,000 just to beat a trivial guess. So our first correction should adjust the recipe for difficulty, not 20,000 separate numbers.

People also differ in kind. In a [small Japanese study](https://arxiv.org/html/2410.18567), Chinese speakers rated words of Chinese origin easier than other advanced learners did. Mixing such groups without saying so [shifts the difficulties](https://www.uv.es/revispsi/articulos1.11/7EGGEN.pdf).

## What to save from day one

Later we will want to ask: "Would a different feed have taught more?" Old records can answer only if we know how likely each card was to be shown. A [2026 study of four learning systems](https://arxiv.org/html/2606.23015) had to guess those chances afterwards. In one system everyone got the same first question, so that step had to be thrown out.

So the feed should choose with a little chance among its best few cards, and record the list and the odds.

Even so, old records can judge one choice at a time, not a month of teaching. With just 20 two-way choices there are over a million possible paths, so almost nobody followed the one you want to test. Whole feeds must be compared by giving different people different feeds.

## Do not trust one simulation

A sobering story is in [Shayan Doroudi's thesis](https://www.csd.cmu.edu/sites/default/files/phd-thesis/CMU-CS-19-110.pdf). His team designed a lesson plan that their simulation said would be hugely better. With real pupils there was no significant difference. Trying it on other kinds of simulated pupil would have raised the alarm. Yet a second plan, chosen with several simulations, also failed to beat the ordinary one. Several simulations are a good way to reject ideas, not proof that one works.

## Can a chatbot play the student?

Not for this. On [school maths questions](https://arxiv.org/html/2601.09953), pretend students matched real difficulty moderately to well (0.40 to 0.78, where 1 is perfect), and models that were worse at maths often did better. Simply asking for the pass rate was near useless. [AgentCAT](https://arxiv.org/html/2606.21832) tests its system largely against answers written by its own pretend students. I found no test of this for Japanese vocabulary.
