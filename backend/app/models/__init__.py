"""
Exporta todos os modelos para facilitar imports.
"""
from .base import BaseModel
from .user import User, UserRole
from .category import Category
from .product import Product
from .product_variant import ProductVariant
from .inventory import Inventory, InventoryMovement, MovementType
from .customer import Customer, CustomerType
from .sale import Sale, SaleItem, SaleStatus, PaymentMethod
from .payment_discount import PaymentDiscount
from .stock_entry import StockEntry, EntryType
from .entry_item import EntryItem
from .store import Store
from .subscription import Subscription
from .conditional_shipment import ConditionalShipment, ConditionalShipmentItem
from .notification import PushToken, NotificationLog, AppNotification, WebPushSubscription
from .refresh_token import RefreshToken
from .sale_return import SaleReturn, ReturnItem
from .look import Look, LookItem
from .wishlist import Wishlist
from .product_tag import ProductTag
from .expense import Expense, ExpenseCategory
from .supplier import Supplier
from .supplier_product import SupplierProduct
from .audit_log import AuditLog
from .product_media import ProductMedia
from .pdv_terminal import PDVTerminal
from .pix_transaction import PixTransaction
from .label_printer import LabelPrinter, ConnectionType, PrinterProtocol
from .print_job import PrintJob, PrintJobStatus
from .whatsapp_cloud import (
    WhatsAppCloudNumber, WhatsAppContact, WhatsAppConversation, WhatsAppConversationLabel, WhatsAppLabel,
    WhatsAppMessage, WhatsAppQuickReply,
)
from .legal_acceptance import LegalAcceptance
from .system_notice import SystemNotice  # noqa: F401
from .catalog_counter import CatalogCounter
from .custom_size import CustomSize
from .error_log import ErrorLog
from .supplier_return import SupplierReturn
from .gift import Gift, GiftItem  # noqa: F401
from .label_queue import LabelPrintJob, LabelQueueItem  # noqa: F401
from .stock_count import StockCount, StockCountItem
from .cash_register import CashSession, CashMovement
from .finance import FinancialAccount, AccountTransfer, Payable, AccountEntry, MonthClosing, FinanceApproval, FinanceApprovalVote
from .loyalty import LoyaltyEntry
from .entry_item_event import EntryItemEvent
from .receivable import Receivable, ReceivablePayment
from .entry_supplier_discount import EntrySupplierDiscount

__all__ = [
    # Base
    "BaseModel",

    # User
    "User",
    "UserRole",

    # Category
    "Category",


    # Product
    "Product",
    
    # Product Variant
    "ProductVariant",

    # Inventory
    "Inventory",
    "InventoryMovement",
    "MovementType",

    # Customer
    "Customer",
    "CustomerType",

    # Sale
    "Sale",
    "SaleItem",
    "SaleStatus",
    "PaymentMethod",
    
    # Payment Discount
    "PaymentDiscount",

    # Stock Entry
    "StockEntry",
    "EntryType",

    # Entry Item
    "EntryItem",

    # Store (Tenant)
    "Store",
    
    # Subscription
    "Subscription",
    
    # Conditional Shipment
    "ConditionalShipment",
    "ConditionalShipmentItem",

    # Notifications
    "PushToken",
    "WebPushSubscription",
    "NotificationLog",
    "AppNotification",
    "RefreshToken",
    "StockCount",
    "StockCountItem",
    
    # Sale Return
    "SaleReturn",
    "ReturnItem",

    # Lookbook
    "Look",
    "LookItem",
    "Wishlist",
    "ProductTag",

    # Expense
    "Expense",
    "ExpenseCategory",

    # Supplier
    "Supplier",
    "SupplierProduct",

    # Audit
    "AuditLog",

    # Product Media (galeria)
    "ProductMedia",

    # PDV Terminal
    "PDVTerminal",

    # PIX Transactions (auditoria + idempotência)
    "PixTransaction",

    # Etiquetas e Impressão (Elgin L42 Pro)
    "LabelPrinter",
    "ConnectionType",
    "PrinterProtocol",
    "PrintJob",
    "PrintJobStatus",

    # WhatsApp oficial (Cloud API da Meta)
    "WhatsAppCloudNumber",
    "LegalAcceptance",
    "CatalogCounter",
    "CustomSize",
    "WhatsAppConversation",
    "WhatsAppMessage",
    "WhatsAppContact",
]
