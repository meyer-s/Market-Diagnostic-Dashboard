from sqlalchemy import Column, String, Text

from app.core.db import Base


class PortfolioScenario(Base):
    __tablename__ = "portfolio_scenario"

    share_id = Column(String(16), primary_key=True)
    payload = Column(Text, nullable=False)
