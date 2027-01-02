Feature: A model picker can show a detail next to the picked model
  As someone picking the model a feature runs on
  I want a short detail, such as its price, next to the model's name
  So that I see what the pick costs without opening the list

  @integration
  Scenario: A model picker shows a detail after the picked model's name
    Given a model picker with a picked model, the detail "$0.40 per 1,000" and the body font
    Then the detail shows after the model's name
    And in a picker too narrow for both, the name is read whole and the detail is left out
    And the name uses the body font, while a picker without these keeps the mono name and no detail
