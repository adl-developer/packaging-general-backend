import {
  companyLetters,
  customerCodeLetters,
  generateCustomerCode,
  parseCustomerCode,
  personLetters,
} from "../customer-code"

describe("Customer ID letters", () => {
  it("matches the manager's example", () => {
    expect(
      customerCodeLetters({ company: "Tom Limited", first_name: "Rachael", last_name: "Adjei" })
    ).toBe("TLRA")
  })

  it("company rules", () => {
    expect(companyLetters("Kofi Foods Enterprise")).toBe("KF")
    expect(companyLetters("Accra")).toBe("AC")
    expect(companyLetters("T&L Packaging Ltd")).toBe("TP")
    expect(companyLetters("Q")).toBe("QX")
    expect(companyLetters("")).toBe("IN")
    expect(companyLetters(null)).toBe("IN")
    expect(companyLetters("123 !!")).toBe("IN")
  })

  it("person rules", () => {
    expect(personLetters({ first_name: "Rachael", last_name: "Adjei-Mensah" })).toBe("RA")
    expect(personLetters({ first_name: "Kwame" })).toBe("KW")
    expect(personLetters({ full_name: "Ama Serwaa Boateng" })).toBe("AB")
    expect(personLetters({ first_name: "Émile", last_name: "Zola" })).toBe("EZ")
    expect(personLetters({ email: "joe.k@example.com" })).toBe("JO")
    expect(personLetters({ email: "123@example.com" })).toBe("XX")
  })

  it("formats and parses", () => {
    const code = generateCustomerCode("TLRA")
    expect(code).toMatch(/^C-TLRA-[0-9A-HJKMNP-TV-Z]{4}$/)
    expect(parseCustomerCode("c-tlra-1y8h")).toBe("C-TLRA-1Y8H")
    expect(parseCustomerCode("C TLRA 1Y8H")).toBe("C-TLRA-1Y8H")
    expect(parseCustomerCode("C-TLRA-IY8H")).toBe("C-TLRA-1Y8H")
    expect(parseCustomerCode("Tom Limited")).toBeNull()
  })
})
