# Before writing code

Read the code the change touches and trace the real flow first. Then stop at the first of these that applies:

1. Does this need to exist? If not, skip it.
2. Is it already in this repository, or in another acme repository? Reuse it.
3. Does the standard library, the platform or an installed dependency do it? Use that.
4. Can it be one simple line? Write the line.
5. Otherwise write the minimum code that meets the requirement safely.

No step removes input validation at a trust boundary, data-loss handling, security or accessibility. A new tool, script, service or top-level folder lands with its README in the same change.
